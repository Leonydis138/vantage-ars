/**
 * api.ts — server functions for the v2 desk pages and the public tools.
 *
 * Office reads and writes require the founder. Public tool results are the only
 * anonymous write, rate-limited per connection, and they never create a customer
 * record on their own.
 */

import { createServerFn } from "@tanstack/react-start";
import { clientKey, createRateLimiter, str } from "../office/guard";
import { founderMiddleware } from "../office/founder-gate";
import * as store from "./store.server";
import {
  close,
  evolve,
  ledgerConfirm,
  ledgerDismiss,
  vantageBrief,
} from "./agents";
import { importStatementCsv, runDeskTick } from "./events";
import { searchKnowledge } from "./vector";
import { overdueStage, toCents } from "./money";
import type { EnquiryStatus } from "./types";

const POLICY_KEYS = [
  "KILL_SWITCH_OUTBOUND",
  "HOLD_OVER_ZAR",
  "DAILY_ACTION_CAP",
  "OUTBOUND_PER_ENQUIRY_DAY",
  "TRUSTED_QUOTE_AUTO_APPROVE_ZAR",
  "BANK_FEED",
] as const;

const toolLimiter = createRateLimiter(20, 60 * 60 * 1000);

export const getDeskOverview = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => {
    const [counts, enquiries, deposits, invoices] = await Promise.all([
      store.deskCounts(),
      store.listEnquiries(10),
      store.listDeposits(10),
      store.listInvoices(100),
    ]);
    return {
      counts,
      recentEnquiries: enquiries,
      recentDeposits: deposits,
      expected: invoices
        .filter((invoice) => invoice.status !== "paid")
        .map((invoice) => ({
          number: invoice.number,
          reference: invoice.reference,
          amountCents: toCents(invoice.totalZar),
          dueDate: invoice.dueDate,
          stage: overdueStage(invoice.dueDate),
        })),
    };
  });

export const getDeskPipeline = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => {
    const [enquiries, contacts] = await Promise.all([
      store.listEnquiries(300),
      store.listContacts(300),
    ]);
    const byId = new Map(contacts.map((contact) => [contact.id, contact]));
    return enquiries.map((enquiry) => ({
      ...enquiry,
      contact: byId.get(enquiry.contactId) ?? null,
    }));
  });

export const moveEnquiry = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { id: string; status: EnquiryStatus }) => input)
  .handler(async ({ data }) => {
    await store.updateEnquiry(data.id, { status: data.status });
    return { ok: true as const };
  });

export const draftQuoteForEnquiry = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { enquiryId: string }) => input)
  .handler(async ({ data }) => close(data.enquiryId));

export const getDeskQuotes = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => {
    const [quotes, enquiries, contacts, jobs] = await Promise.all([
      store.listQuotes(200),
      store.listEnquiries(300),
      store.listContacts(300),
      store.listJobs(200),
    ]);
    const enquiryById = new Map(enquiries.map((enquiry) => [enquiry.id, enquiry]));
    const contactById = new Map(contacts.map((contact) => [contact.id, contact]));
    const jobByQuote = new Map(jobs.map((job) => [job.quoteId, job]));
    return quotes.map((quote) => {
      const enquiry = enquiryById.get(quote.enquiryId) ?? null;
      return {
        ...quote,
        enquiry,
        contact: enquiry ? (contactById.get(enquiry.contactId) ?? null) : null,
        job: jobByQuote.get(quote.id) ?? null,
      };
    });
  });

export const recordQuoteAnswer = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { quoteId: string; answer: "accepted" | "declined"; message: string }) => input)
  .handler(async ({ data }) => {
    const quote = await store.getQuote(data.quoteId);
    if (!quote) return { ok: false as const, error: "No quote." };
    if (data.answer === "accepted") {
      await store.updateQuoteStatus(quote.id, "accepted", { message: str(data.message, 2000) });
      await store.updateEnquiry(quote.enquiryId, { status: "accepted" });
      const { emit } = await import("./events");
      await emit("quote.accepted", "quote", quote.id);
      return { ok: true as const };
    }
    await store.updateQuoteStatus(quote.id, "declined", { message: str(data.message, 2000) });
    await store.updateEnquiry(quote.enquiryId, {
      status: "rejected",
      nextBestAction: "Quote declined in writing. No work starts.",
    });
    return { ok: true as const };
  });

export const getDeskJobs = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => {
    const [jobs, quotes] = await Promise.all([store.listJobs(200), store.listQuotes(200)]);
    const quoteById = new Map(quotes.map((quote) => [quote.id, quote]));
    return jobs.map((job) => ({ ...job, quote: quoteById.get(job.quoteId) ?? null }));
  });

export const getDeskInvoices = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => {
    const invoices = await store.listInvoices(200);
    return Promise.all(
      invoices.map(async (invoice) => {
        const enquiry = await store.enquiryForInvoice(invoice.id);
        const contact = enquiry ? await store.getContact(enquiry.contactId) : null;
        return {
          ...invoice,
          enquiry,
          contact,
          stage: overdueStage(invoice.dueDate),
        };
      }),
    );
  });

export const getDeskDeposits = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => {
    const [deposits, invoices, policy] = await Promise.all([
      store.listDeposits(300),
      store.listInvoices(300),
      store.readPolicy(),
    ]);
    return {
      deposits,
      invoices: invoices.filter((invoice) => invoice.status !== "paid"),
      bankFeed: policy.BANK_FEED ?? "none",
      paymentsInbox: policy.PAYMENTS_INBOX ?? "payments@vantage-ars.co.za",
    };
  });

export const uploadStatement = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { csv: string }) => input)
  .handler(async ({ data }) => {
    const csv = str(data.csv, 400_000);
    if (!csv.trim()) return { ok: false as const, error: "Paste or upload a statement CSV." };
    const result = await importStatementCsv(csv, "owner statement upload");
    return { ok: true as const, ...result };
  });

export const confirmDeposit = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { depositId: string; invoiceId: string }) => input)
  .handler(async ({ data }) => ledgerConfirm(data.depositId, data.invoiceId));

export const dismissDeposit = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { depositId: string }) => input)
  .handler(async ({ data }) => ledgerDismiss(data.depositId));

export const getDeskPolicy = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => {
    const policy = await store.readPolicy();
    let proposal: Record<string, string> | null = null;
    try {
      const parsed = JSON.parse(policy.EVOLVE_PROPOSAL ?? "null");
      if (parsed && typeof parsed === "object") proposal = parsed as Record<string, string>;
    } catch {
      proposal = null;
    }
    return { policy, proposal };
  });

export const saveDeskPolicy = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { values: Record<string, string> }) => input)
  .handler(async ({ data }) => {
    const written: string[] = [];
    for (const key of POLICY_KEYS) {
      const raw = data.values[key];
      if (raw === undefined) continue;
      const value = String(raw).trim();
      if (!value) continue;
      if (key === "KILL_SWITCH_OUTBOUND") {
        if (!["true", "false"].includes(value.toLowerCase())) {
          return { ok: false as const, error: "Kill switch must be true or false." };
        }
        await store.writePolicy(key, value.toLowerCase());
      } else if (key === "BANK_FEED") {
        if (!["none", "open_banking", "alerts", "statement"].includes(value)) {
          return { ok: false as const, error: "Unknown bank feed." };
        }
        await store.writePolicy(key, value);
      } else {
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0) {
          return { ok: false as const, error: `${key} must be a positive number.` };
        }
        await store.writePolicy(key, String(Math.round(number)));
      }
      written.push(key);
    }
    return { ok: true as const, written };
  });

export const setKillSwitch = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { on: boolean }) => input)
  .handler(async ({ data }) => {
    await store.writePolicy("KILL_SWITCH_OUTBOUND", data.on ? "true" : "false");
    return { ok: true as const };
  });

export const decideEvolveProposal = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { approve: boolean }) => input)
  .handler(async ({ data }) => {
    const policy = await store.readPolicy();
    let proposal: { key?: string; to?: string } | null = null;
    try {
      proposal = JSON.parse(policy.EVOLVE_PROPOSAL ?? "null");
    } catch {
      // A malformed proposal is treated as none.
    }
    if (!proposal?.key || !proposal.to) {
      return { ok: false as const, error: "No proposal is waiting." };
    }
    if (data.approve) await store.writePolicy(proposal.key, String(proposal.to), "Approved by the owner.");
    await store.writePolicy("EVOLVE_PROPOSAL", "", data.approve ? "Applied." : "Rejected by the owner.");
    return { ok: true as const, applied: data.approve };
  });

export const getDeskKnowledge = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .validator((input: { query?: string } | undefined) => input ?? {})
  .handler(async ({ data }) => {
    const items = await store.listKnowledge(200);
    const query = str(data.query, 300).trim();
    if (!query) return { items, matches: [] };
    const matches = await searchKnowledge(query, 10);
    return { items, matches };
  });

export const getDeskReports = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => store.listReports(60));

export const generateDeskReport = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .validator((input: { type: "daily" | "weekly" }) => input)
  .handler(async ({ data }) => vantageBrief(data.type));

export const getDeskAgentRuns = createServerFn({ method: "GET" })
  .middleware([founderMiddleware])
  .handler(async () => ({
    runs: await store.listAgentRuns(80),
    log: await store.listActionLog(80),
  }));

export const runDeskNow = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .handler(async () => runDeskTick());

export const proposeEvolve = createServerFn({ method: "POST" })
  .middleware([founderMiddleware])
  .handler(async () => evolve());

/* ------------------------------------------------------------------ public */

export const saveToolResult = createServerFn({ method: "POST" })
  .validator(
    (input: { toolName: string; input: string; output: string; enquiryId?: string }) => input,
  )
  .handler(async ({ data }) => {
    let request: Request | undefined;
    try {
      const server = await import("@tanstack/react-start/server");
      request = server.getRequest();
    } catch {
      request = undefined;
    }
    if (!toolLimiter.allow(clientKey(request?.headers))) {
      return { ok: false as const, error: "Too many tool runs from this connection." };
    }
    const toolName = str(data.toolName, 80).trim();
    if (!toolName) return { ok: false as const, error: "Unknown tool." };
    const result = await store.recordToolResult({
      toolName,
      input: str(data.input, 4000),
      output: str(data.output, 20_000),
      enquiryId: str(data.enquiryId ?? "", 80) || null,
    });
    return { ok: true as const, id: result.id };
  });
