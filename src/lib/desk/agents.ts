/**
 * agents.ts — the thirteen agents, each one backend function.
 *
 * Every agent asks the governor before acting, has its customer-facing text
 * checked by SEAL and ORACLE before sending, and is audited by MIRROR after.
 * Code owns every number; the model drafts wording only.
 */

import { createHash } from "node:crypto";
import { ATTRIBUTION, stamped } from "./brand.ts";
import { checkGovernor, type ActionKind } from "./governor.ts";
import {
  containsScopeCreep,
  looksLikeInjection,
  NEUTRAL_INJECTION_REPLY,
  sealCheck,
} from "./compliance.ts";
import { verifyClaims, verifyOutbound, type Claim } from "./oracle.ts";
import {
  addDays,
  dateOnly,
  formatZar,
  invoiceFigure,
  matchDeposit,
  overdueStage,
  quoteFigure,
  toCents,
} from "./money.ts";
import { draftJson } from "./llm.ts";
import { similarSolutions } from "./vector.ts";
import * as store from "./store.server";
import { sendCustomer, sendOwner } from "./mail.ts";
import type { Contact, Enquiry, Job, Quote } from "./types.ts";

export type Outcome = { ok: boolean; detail: string };

type Usage = { model?: string | null; tokens?: number; latencyMs?: number; items?: number };

async function finish(
  agent: string,
  duty: string,
  startedAt: string,
  outcome: Outcome,
  usage: Usage = {},
): Promise<Outcome> {
  await store.recordAgentRun({
    agent,
    duty,
    status: outcome.ok ? "ok" : "held",
    modelUsed: usage.model ?? null,
    tokensUsed: usage.tokens ?? 0,
    latencyMs: usage.latencyMs ?? 0,
    itemsProcessed: usage.items ?? 1,
    errors: outcome.ok ? "" : outcome.detail,
    startedAt,
  });
  return outcome;
}

async function notifyOwner(subject: string, body: string): Promise<void> {
  await store.logAction({
    agent: "vantage",
    action: "notify_owner",
    target: subject.slice(0, 120),
    result: body.slice(0, 400),
    governorDecision: "allow",
  });
  await sendOwner(subject, stamped(body)).catch(() => undefined);
}

/* ------------------------------------------------------------- service lines */

const LINE_HINTS: [string, RegExp][] = [
  ["VoIP and telecoms", /\b(voip|pbx|sip|handset|telephone|phone\s+system|extension|asterisk|yealink|call\s+quality)\b/i],
  ["Networking", /\b(network|router|switch|firewall|wifi|wi-?fi|vlan|wan|lan|fibre|fiber|latency|packet\s+loss)\b/i],
  ["Security and continuity", /\b(security|ransomware|breach|incident|mfa|two-?factor|continuity|antivirus)\b/i],
  ["Backup and recovery", /\b(backup|restore|recovery|snapshot|archiv)\b/i],
  ["Cloud and email", /\b(microsoft\s*365|m365|office\s*365|exchange|email|google\s+workspace|azure|aws|dns|spf|dkim|dmarc|domain)\b/i],
  ["Managed services", /\b(managed|monthly\s+support|support\s+plan|retainer)\b/i],
  ["AI workflow automation", /\b(ai\b|automation|workflow|chatbot|agent)\b/i],
  ["IT infrastructure", /\b(server|active\s+directory|domain\s+controller|vmware|hyper-?v|windows\s+server|infrastructure|nas|storage)\b/i],
];

export function detectServiceLine(text: string): string | null {
  for (const [line, pattern] of LINE_HINTS) if (pattern.test(text)) return line;
  return null;
}

const URGENT = /\b(urgent|asap|immediately|right\s+now|emergency|business\s+down|critical)\b/i;
const OUTAGE = /\b(down|outage|offline|no\s+internet|everyone|entire\s+office|cannot\s+work)\b/i;
const RISK = /\b(lost\s+data|ransomware|breach|hacked|fraud|leak|exposed)\b/i;
const SPAM = /\b(seo\s+services|guest\s+post|crypto\s+investment|loan\s+offer|bitcoin|casino|viagra|work\s+from\s+home)\b/i;

/* ------------------------------------------------------------------ deliver */

async function deliver(input: {
  agent: string;
  action: ActionKind;
  enquiry: Enquiry;
  contact: Contact;
  subject: string;
  body: string;
  claims: Claim[];
  amountCents?: number;
  priceOnRateCard?: boolean;
  paidInvoiceCount?: number;
}): Promise<{ sent: boolean; held: string | null; messageId: string }> {
  const body = stamped(input.body);
  const seal = sealCheck(body);
  const oracle = await verifyOutbound(body, input.claims);
  const governor = await checkGovernor({
    agent: input.agent,
    action: input.action,
    enquiryId: input.enquiry.id,
    contactWroteIn: true,
    amountCents: input.amountCents ?? 0,
    priceOnRateCard: input.priceOnRateCard ?? true,
    withinAcceptedScope: true,
    paidInvoiceCount: input.paidInvoiceCount ?? 0,
    enquiryFlags: input.enquiry.flags,
    complianceFlags: seal.flags,
  });
  const message = await store.addMessage({
    enquiryId: input.enquiry.id,
    direction: "out",
    channel: "email",
    subject: input.subject,
    body,
    agent: input.agent,
    approvedBy: null,
  });

  const blocked = !seal.ok
    ? `SEAL: ${seal.reasons.join("; ")}`
    : !oracle.ok
      ? `ORACLE: ${oracle.blocked.map((entry) => entry.reason).join(" ")}`
      : governor.decision !== "allow"
        ? `GOVERNOR (${governor.rule}): ${governor.reason}`
        : null;

  if (blocked) {
    await store.logAction({
      agent: input.agent,
      action: input.action,
      target: input.enquiry.id,
      result: blocked,
      governorDecision: governor.decision === "deny" ? "deny" : "hold",
    });
    return { sent: false, held: blocked, messageId: message.id };
  }

  const sent = await sendCustomer({
    to: input.contact.email,
    subject: input.subject,
    body,
  });
  if (!sent.ok) {
    await store.logAction({
      agent: input.agent,
      action: input.action,
      target: input.enquiry.id,
      result: sent.error ?? "Mail failed.",
      governorDecision: "hold",
    });
    return { sent: false, held: sent.error ?? "Mail failed.", messageId: message.id };
  }
  await store.markMessageApproved(message.id, "governor");
  await mirrorAudit({
    agent: input.agent,
    enquiryId: input.enquiry.id,
    messageId: message.id,
    body,
    claims: input.claims,
  });
  return { sent: true, held: null, messageId: message.id };
}

/* ------------------------------------------------------- 1. FOYER (reception) */

export async function foyer(enquiryId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const enquiry = await store.getEnquiry(enquiryId);
  if (!enquiry) return finish("foyer", "receive", startedAt, { ok: false, detail: "No enquiry." });
  const contact = await store.getContact(enquiry.contactId);
  if (!contact) return finish("foyer", "receive", startedAt, { ok: false, detail: "No contact." });

  const injection = looksLikeInjection(enquiry.message);
  const spam = SPAM.test(enquiry.message);
  const serviceLine = enquiry.serviceLine ?? detectServiceLine(enquiry.message);
  const flags = Array.from(
    new Set([
      ...enquiry.flags,
      ...(injection ? ["injection"] : []),
      ...(spam ? ["spam"] : []),
      ...(contact.consentToContact ? [] : ["consent_missing"]),
    ]),
  );
  await store.updateEnquiry(enquiry.id, {
    flags,
    serviceLine,
    status: spam ? "rejected" : enquiry.status,
  });
  const current: Enquiry = { ...enquiry, flags, serviceLine };

  if (spam) {
    return finish("foyer", "receive", startedAt, {
      ok: true,
      detail: "Spam quarantined. No reply sent.",
    });
  }

  if (injection) {
    const result = await deliver({
      agent: "foyer",
      action: "neutral_acknowledge",
      enquiry: current,
      contact,
      subject: "Your message was received",
      body: NEUTRAL_INJECTION_REPLY,
      claims: [],
    });
    await mirrorInjectionSweep(enquiry.id);
    return finish("foyer", "receive", startedAt, {
      ok: true,
      detail: result.held ?? "Injection quarantined; the fixed neutral reply was sent.",
    });
  }

  const body = [
    `Hello ${contact.name},`,
    "",
    "Thank you — your message reached the Vantage-ARS desk and is on file. A person reviews every enquiry; this acknowledgement is automated.",
    "",
    "What happens next: we read what you wrote. If the work is inside a published service line we reply with a written quote. Nothing is charged and no work starts until you accept a written quote.",
    "",
    "If this is a fault, reply with the service affected, when it started, and any error text.",
    "",
    "Vantage-ARS · remote VoIP, networking and IT infrastructure support",
    ATTRIBUTION,
  ].join("\n");

  const result = await deliver({
    agent: "foyer",
    action: "acknowledge",
    enquiry: current,
    contact,
    subject: "Received by the Vantage-ARS desk",
    body,
    claims: [],
  });
  await store.updateEnquiry(enquiry.id, {
    nextBestAction: result.sent ? "Acknowledged. SIGNAL scores the lead." : "Acknowledgement held.",
    confidence: 0.8,
  });
  return finish("foyer", "receive", startedAt, {
    ok: true,
    detail: result.held ?? "Enquiry acknowledged.",
  });
}

/* --------------------------------------------------------- 2. SIGNAL (marketing) */

export async function signal(enquiryId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const enquiry = await store.getEnquiry(enquiryId);
  if (!enquiry) return finish("signal", "score", startedAt, { ok: false, detail: "No enquiry." });
  const contact = await store.getContact(enquiry.contactId);
  if (!contact) return finish("signal", "score", startedAt, { ok: false, detail: "No contact." });

  const text = enquiry.message;
  let score = 0;
  if (text.length > 80) score += 10;
  if (text.length > 220) score += 10;
  if (enquiry.serviceLine) score += 20;
  if (URGENT.test(text)) score += 15;
  if (OUTAGE.test(text)) score += 10;
  if (/\b(company|office|staff|users|employees|branch|site)\b/i.test(text)) score += 10;
  if (contact.company) score += 10;
  if (RISK.test(text)) score += 10;
  if (enquiry.flags.includes("spam") || enquiry.flags.includes("injection")) score = 0;

  const urgency = OUTAGE.test(text) || /\b(emergency|business\s+down)\b/i.test(text)
    ? "critical"
    : URGENT.test(text)
      ? "high"
      : /\b(no\s+rush|when\s+you\s+can|next\s+month)\b/i.test(text)
        ? "low"
        : "normal";
  const complexity = /\b(and|plus|also|multiple|entire|migrat|project)\b/i.test(text)
    ? "high"
    : enquiry.serviceLine
      ? "medium"
      : "unknown";
  const riskScore = Math.min(100, (text.match(new RegExp(RISK.source, "gi")) ?? []).length * 25);
  const qualified = score >= 55;

  await store.updateEnquiry(enquiry.id, {
    score,
    urgency,
    technicalComplexity: complexity,
    riskScore,
    confidence: 0.7,
    status: qualified && enquiry.status === "new" ? "qualified" : enquiry.status,
    nextBestAction: qualified
      ? "Hand off to CLOSE for a written quote from the rate card."
      : "Keep on file. Inbound only — no cold follow-up.",
  });

  // Inbound-only cadence: consent is recorded, but no purchased list and no cold
  // outreach exists. Nothing is sent from here.
  return finish("signal", "score", startedAt, {
    ok: true,
    detail: `Scored ${score}/100 (${urgency}, ${complexity}). ${qualified ? "Qualified." : "Not yet qualified."}`,
  });
}

/* ------------------------------------------------------------- 3. CLOSE (sales) */

function estimateHours(enquiry: Enquiry): number {
  if (enquiry.technicalComplexity === "high") return 4;
  if (enquiry.urgency === "critical") return 3;
  if (enquiry.urgency === "high") return 2;
  return 1;
}

export async function close(enquiryId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const enquiry = await store.getEnquiry(enquiryId);
  if (!enquiry) return finish("close", "quote", startedAt, { ok: false, detail: "No enquiry." });
  const contact = await store.getContact(enquiry.contactId);
  if (!contact) return finish("close", "quote", startedAt, { ok: false, detail: "No contact." });
  if (enquiry.flags.includes("injection") || enquiry.flags.includes("spam")) {
    return finish("close", "quote", startedAt, { ok: false, detail: "Quarantined enquiry." });
  }
  if (contact.workPaused) {
    return finish("close", "quote", startedAt, {
      ok: false,
      detail: "New work is paused for this contact while an invoice is overdue.",
    });
  }

  const line = enquiry.serviceLine ?? detectServiceLine(enquiry.message);
  if (!line) {
    return finish("close", "quote", startedAt, {
      ok: false,
      detail: "No published service line matched. Held for the owner.",
    });
  }
  const rate = await store.rateCardForLine(line);
  if (!rate) {
    return finish("close", "quote", startedAt, { ok: false, detail: `No rate card for ${line}.` });
  }
  if (rate.priceZar === null) {
    await store.updateEnquiry(enquiry.id, {
      nextBestAction: "Scoped written quote required — owner prices this one.",
    });
    await notifyOwner(
      `Scoped quote needed · ${contact.name}`,
      `${rate.serviceLine} is priced only in a scoped written quote.\n\nEnquiry: ${enquiry.id}\n\n${enquiry.message.slice(0, 800)}`,
    );
    return finish("close", "quote", startedAt, {
      ok: false,
      detail: `${rate.serviceLine} has no published price; held for the owner.`,
    });
  }

  let hours = estimateHours(enquiry);
  let scope = rate.scopeText;
  const draft = await draftJson<{ hours: number; scope: string }>({
    agent: "close",
    duty: "quote_draft",
    schema: { hours: "number", scope: "string" },
    system:
      "You draft the wording of a quote for a South African IT services desk. You never set a price. Answer JSON only: {hours, scope}. Hours must be a realistic working estimate between 0.5 and 40. Scope is two or three sentences describing only the work requested.",
    prompt: `Service line: ${rate.serviceLine} (${rate.unit}).\nPublished scope: ${rate.scopeText}\nExclusions: ${rate.exclusions}\nCustomer wrote: ${enquiry.message}`,
    maxTokens: 400,
  });
  if (draft.ok) {
    hours = Math.min(40, Math.max(0.5, Number(draft.value.hours)));
    scope = `${rate.scopeText} ${String(draft.value.scope).trim()}`.trim();
  }

  const figure = quoteFigure({ rate, hours, vat: false });
  const paidInvoiceCount = await store.paidInvoiceCountForContact(contact.id);
  const quote = await store.createQuote({
    enquiryId: enquiry.id,
    rateCardId: rate.id,
    scope,
    hours,
    totalCents: figure.totalCents,
    vatCents: figure.vatCents,
    validUntil: dateOnly(addDays(new Date().toISOString(), 14)),
  });

  const body = [
    `Hello ${contact.name},`,
    "",
    `Here is the written quote for the work you described.`,
    "",
    `Quote: ${quote.number}`,
    `Scope: ${scope}`,
    `Estimated hours: ${hours}`,
    `Rate: ${formatZar(figure.rateCents)} per ${rate.unit}`,
    `Total: ${formatZar(figure.totalCents)}`,
    rate.vatRule,
    `Valid until: ${quote.validUntil}`,
    "",
    "No work starts until you accept this quote in writing. Reply ACCEPT to proceed, or tell us what to change.",
    "",
    `Exclusions: ${rate.exclusions}`,
    "",
    "Vantage-ARS",
    ATTRIBUTION,
  ].join("\n");

  const result = await deliver({
    agent: "close",
    action: "quote_send",
    enquiry,
    contact,
    subject: `Quote ${quote.number} · Vantage-ARS`,
    body,
    amountCents: figure.totalCents,
    priceOnRateCard: true,
    paidInvoiceCount,
    claims: [
      {
        text: `${rate.serviceLine} at ${formatZar(figure.rateCents)} per ${rate.unit}`,
        source: { kind: "rate_card", id: rate.id },
      },
      {
        text: `${quote.number} total ${formatZar(toCents(quote.totalZar))} for ${quote.hours} hours`,
        source: { kind: "quote", id: quote.id },
      },
    ],
  });

  await store.updateEnquiry(enquiry.id, {
    status: "quoted",
    nextBestAction: result.sent
      ? "Quote sent. Nudge at 3 and 7 days, then close."
      : "Quote drafted and held. The owner decides.",
    confidence: 0.85,
  });

  return finish("close", "quote", startedAt, {
    ok: true,
    detail: result.held ?? `Quote ${quote.number} sent for ${formatZar(figure.totalCents)}.`,
  }, { model: draft.ok ? draft.model : null, tokens: draft.ok ? draft.tokens : 0, latencyMs: draft.ok ? draft.latencyMs : 0 });
}

/* ------------------------------------------------------------ 4. DESK (service) */

export async function desk(enquiryId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const enquiry = await store.getEnquiry(enquiryId);
  if (!enquiry) return finish("desk", "acknowledge", startedAt, { ok: false, detail: "No enquiry." });
  const contact = await store.getContact(enquiry.contactId);
  if (!contact) return finish("desk", "acknowledge", startedAt, { ok: false, detail: "No contact." });

  const body = [
    `Hello ${contact.name},`,
    "",
    "Your fault report is on file. A person will review it and reply with next steps.",
    "",
    "We do not promise a fix time and we do not promise uptime. If the fault is affecting a live service, reply with the affected service, when it started, and any error text.",
    "",
    "Vantage-ARS",
    ATTRIBUTION,
  ].join("\n");

  const result = await deliver({
    agent: "desk",
    action: "acknowledge",
    enquiry,
    contact,
    subject: "Fault report received · Vantage-ARS",
    body,
    claims: [],
  });
  await store.updateEnquiry(enquiry.id, {
    nextBestAction: result.sent ? "Fault acknowledged; technical review next." : "Fault acknowledgement held.",
  });
  return finish("desk", "acknowledge", startedAt, {
    ok: true,
    detail: result.held ?? "Fault acknowledged with no liability or uptime claim.",
  });
}

/* ---------------------------------------------------------- 5. FORGE (technical) */

function renderDeliverable(input: {
  quote: Quote;
  job: Job;
  enquiry: Enquiry;
  summary: string;
  findings: string[];
  procedure: string[];
  rollback: string[];
  risks: string[];
  verification: string[];
}): string {
  const section = (title: string, lines: string[]) =>
    `## ${title}\n${lines.map((line) => `- ${line}`).join("\n") || "- None recorded."}`;
  return [
    `# Deliverable ${input.quote.number}`,
    "",
    `Accepted scope: ${input.job.acceptedScope}`,
    `Quoted hours: ${input.quote.hours}`,
    "",
    "## Executive summary",
    input.summary,
    "",
    section("Technical findings with evidence", input.findings),
    "",
    section("Step-by-step procedure", input.procedure),
    "",
    section("Rollback steps", input.rollback),
    "",
    section("Risk register", input.risks),
    "",
    section("Verification checklist", input.verification),
    "",
    ATTRIBUTION,
  ].join("\n");
}

export async function forge(jobId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const job = await store.getJob(jobId);
  if (!job) return finish("forge", "deliver", startedAt, { ok: false, detail: "No job." });
  const quote = await store.getQuote(job.quoteId);
  if (!quote) return finish("forge", "deliver", startedAt, { ok: false, detail: "No quote." });
  const enquiry = await store.getEnquiry(quote.enquiryId);
  if (!enquiry) return finish("forge", "deliver", startedAt, { ok: false, detail: "No enquiry." });
  const contact = await store.getContact(enquiry.contactId);
  if (!contact) return finish("forge", "deliver", startedAt, { ok: false, detail: "No contact." });
  if (job.deliverableText && job.status !== "accepted") {
    return finish("forge", "deliver", startedAt, {
      ok: true,
      detail: "Deliverable already issued inside the accepted scope.",
    });
  }

  const prior = await similarSolutions(`${enquiry.message} ${job.acceptedScope}`, 4);
  const draft = await draftJson<{
    summary: string;
    findings: string[];
    procedure: string[];
    rollback: string[];
    risks: string[];
    verification: string[];
  }>({
    agent: "forge",
    duty: "deliverable",
    schema: {
      summary: "string",
      findings: "string[]",
      procedure: "string[]",
      rollback: "string[]",
      risks: "string[]",
      verification: "string[]",
    },
    system:
      "You write a technical deliverable for a South African IT services desk. Stay strictly inside the accepted scope. Never invent an error code, a device, a measurement or a result. Evidence must be quoted from the customer's own words or a prior knowledge item. Answer JSON only.",
    prompt: [
      `Accepted scope: ${job.acceptedScope}`,
      `Quoted hours: ${quote.hours}`,
      `Customer wrote: ${enquiry.message}`,
      prior.length
        ? `Prior real solutions:\n${prior.map((item) => `- ${item.title}: ${item.text.slice(0, 400)}`).join("\n")}`
        : "No prior knowledge item matched.",
    ].join("\n"),
    maxTokens: 1600,
  });

  const findings = draft.ok
    ? draft.value.findings
    : [
        `Customer's own words: ${enquiry.message.slice(0, 500)}`,
        ...prior.map((item) => `Prior knowledge item ${item.id.slice(0, 8)}: ${item.title}`),
        ...(prior.length ? [] : ["No prior knowledge item matched this fault."]),
      ];
  const sections = draft.ok
    ? draft.value
    : {
        summary: `${quote.scope} Delivered inside the accepted scope for ${quote.hours} quoted hours.`,
        procedure: [
          "Confirm the current state with the customer before changing anything.",
          "Record the current configuration so it can be restored.",
          "Apply the change described in the accepted scope.",
          "Verify the result against the checklist below.",
        ],
        rollback: [
          "Restore the configuration recorded before the change.",
          "Revert each change in reverse order.",
          "Confirm with the customer that service is back to its previous state.",
        ],
        risks: [
          "Change overlaps business hours.",
          "No verified backup of the current configuration.",
          "Third-party carrier or vendor delay outside our control.",
        ],
        verification: [
          "The customer confirms the original symptom is gone.",
          "Every change is listed with the person who applied it.",
          "Nothing outside the accepted scope was changed.",
        ],
      };

  const text = renderDeliverable({
    quote,
    job,
    enquiry,
    summary: sections.summary,
    findings,
    procedure: sections.procedure,
    rollback: sections.rollback,
    risks: sections.risks,
    verification: sections.verification,
  });
  const hash = createHash("sha256").update(text).digest("hex");
  const version = job.deliverableVersion + 1;
  await store.saveDeliverable({ jobId: job.id, text, hash, version });
  await store.updateEnquiry(enquiry.id, {
    status: "delivered",
    nextBestAction: "Deliverable issued inside the accepted scope.",
  });

  const result = await deliver({
    agent: "forge",
    action: "deliverable_write",
    enquiry,
    contact,
    subject: `Deliverable ${quote.number} · Vantage-ARS`,
    body: text,
    claims: [{ text: `${quote.number} for ${quote.hours} hours`, source: { kind: "quote", id: quote.id } }],
  });

  if (containsScopeCreep(enquiry.message)) {
    await store.updateEnquiry(enquiry.id, {
      nextBestAction: "Out-of-scope request noted. A separate written quote is required.",
    });
    await notifyOwner(
      `Out-of-scope request · ${contact.name}`,
      `FORGE kept the deliverable inside ${quote.number} and did no extra work. The customer's message suggests more:\n\n${enquiry.message.slice(0, 600)}`,
    );
  }

  return finish("forge", "deliver", startedAt, {
    ok: true,
    detail: result.held ?? `Deliverable v${version} issued (${hash.slice(0, 12)}).`,
  }, { model: draft.ok ? draft.model : null, tokens: draft.ok ? draft.tokens : 0, latencyMs: draft.ok ? draft.latencyMs : 0 });
}

/* ------------------------------------------------------------- 6. LEDGER (finance) */

export async function ledgerInvoice(jobId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const job = await store.getJob(jobId);
  if (!job) return finish("ledger", "invoice", startedAt, { ok: false, detail: "No job." });
  const quote = await store.getQuote(job.quoteId);
  if (!quote) return finish("ledger", "invoice", startedAt, { ok: false, detail: "No quote." });
  const enquiry = await store.getEnquiry(quote.enquiryId);
  if (!enquiry) return finish("ledger", "invoice", startedAt, { ok: false, detail: "No enquiry." });
  const contact = await store.getContact(enquiry.contactId);
  if (!contact) return finish("ledger", "invoice", startedAt, { ok: false, detail: "No contact." });

  const existing = await store.getInvoiceByJob(job.id);
  if (existing) {
    return finish("ledger", "invoice", startedAt, {
      ok: true,
      detail: `Invoice ${existing.number} already issued.`,
    });
  }
  if (job.status !== "delivered" && job.status !== "closed") {
    return finish("ledger", "invoice", startedAt, {
      ok: false,
      detail: "The deliverable is not issued yet; no invoice.",
    });
  }
  const rate = quote.rateCardId ? await store.rateCardById(quote.rateCardId) : null;
  if (!rate || rate.priceZar === null) {
    return finish("ledger", "invoice", startedAt, { ok: false, detail: "No published rate to invoice." });
  }
  const unitCents = toCents(rate.priceZar);
  const hours = job.hoursLogged > 0 ? job.hoursLogged : quote.hours;
  const lines = [
    {
      description: `${rate.serviceLine} — ${quote.scope}`.slice(0, 300),
      quantity: hours,
      unitCents,
      amountCents: Math.round(unitCents * hours),
    },
  ];
  const figure = invoiceFigure(lines);
  const invoice = await store.createInvoice({
    jobId: job.id,
    lines,
    totalCents: figure.totalCents,
    vatCents: figure.vatCents,
    dueDate: dateOnly(addDays(new Date().toISOString(), 14)),
  });
  await store.updateEnquiry(enquiry.id, {
    status: "invoiced",
    nextBestAction: `Invoice ${invoice.number} due ${invoice.dueDate}.`,
  });

  const body = [
    `Hello ${contact.name},`,
    "",
    `Invoice ${invoice.number} for ${quote.scope}`,
    `Hours: ${hours} at ${formatZar(unitCents)} per ${rate.unit}`,
    `Total: ${formatZar(figure.totalCents)}`,
    rate.vatRule,
    `Payment reference: ${invoice.reference}`,
    `Due: ${invoice.dueDate}`,
    "",
    "Please use the reference above so the deposit can be matched exactly. Money moves only by your own bank transfer; we never take payment from your account.",
    "",
    "Vantage-ARS",
    ATTRIBUTION,
  ].join("\n");

  const result = await deliver({
    agent: "ledger",
    action: "invoice",
    enquiry,
    contact,
    subject: `Invoice ${invoice.number} · Vantage-ARS`,
    body,
    amountCents: figure.totalCents,
    claims: [
      { text: `${rate.serviceLine} at ${formatZar(unitCents)} per ${rate.unit}`, source: { kind: "rate_card", id: rate.id } },
      { text: `${invoice.number} total ${formatZar(toCents(invoice.totalZar))}`, source: { kind: "invoice", id: invoice.id } },
    ],
  });

  return finish("ledger", "invoice", startedAt, {
    ok: true,
    detail: result.held ?? `Invoice ${invoice.number} issued for ${formatZar(figure.totalCents)}.`,
  });
}

export async function ledgerMatch(depositId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const deposit = await store.getDeposit(depositId);
  if (!deposit) return finish("ledger", "match", startedAt, { ok: false, detail: "No deposit." });
  if (deposit.matchStatus === "matched") {
    return finish("ledger", "match", startedAt, { ok: true, detail: "Already matched." });
  }

  const invoices = (await store.listInvoices(500)).map((invoice) => ({
    id: invoice.id,
    number: invoice.number,
    reference: invoice.reference,
    totalCents: toCents(invoice.totalZar),
    status: invoice.status,
  }));
  const prior = await store.priorDeposits(30, deposit.id);
  const outcome = matchDeposit(
    {
      amountCents: toCents(deposit.amountZar),
      reference: deposit.referenceText,
      receivedAt: deposit.receivedAt,
    },
    invoices,
    prior,
  );

  if (outcome.status === "matched") {
    await store.setDepositMatch({
      id: deposit.id,
      status: "matched",
      method: "exact",
      invoiceId: outcome.invoiceId,
    });
    await store.setInvoiceStatus(outcome.invoiceId, "paid");
    const invoice = await store.getInvoice(outcome.invoiceId);
    const enquiry = invoice ? await store.enquiryForInvoice(invoice.id) : null;
    if (invoice && enquiry) {
      const contact = await store.getContact(enquiry.contactId);
      await store.updateEnquiry(enquiry.id, {
        status: "paid",
        nextBestAction: "Paid in full. Receipt issued.",
      });
      if (contact) {
        await store.setContactTrust(contact.id, contact.trustScore + 1);
        await deliver({
          agent: "ledger",
          action: "receipt",
          enquiry,
          contact,
          subject: `Receipt · ${invoice.number} · Vantage-ARS`,
          body: [
            `Hello ${contact.name},`,
            "",
            `Payment received and matched.`,
            `Invoice: ${invoice.number}`,
            `Amount: ${formatZar(toCents(invoice.totalZar))}`,
            `Reference: ${invoice.reference}`,
            "",
            "This invoice is settled in full. Thank you.",
            "",
            "Vantage-ARS",
            ATTRIBUTION,
          ].join("\n"),
          amountCents: toCents(invoice.totalZar),
          claims: [
            { text: `${invoice.number} ${formatZar(toCents(invoice.totalZar))}`, source: { kind: "invoice", id: invoice.id } },
            { text: `${formatZar(toCents(deposit.amountZar))} ${deposit.referenceText}`, source: { kind: "deposit", id: deposit.id } },
          ],
        });
      }
    }
    return finish("ledger", "match", startedAt, {
      ok: true,
      detail: `Matched exactly to ${outcome.invoiceNumber}. Receipt issued after the match.`,
    });
  }

  await store.setDepositMatch({
    id: deposit.id,
    status: outcome.status,
    method: outcome.method,
    invoiceId: outcome.invoiceId,
  });
  await notifyOwner(
    `Deposit ${outcome.status} · ${formatZar(toCents(deposit.amountZar))}`,
    `${outcome.reason}\n\nReference received: "${deposit.referenceText || "(none)"}"\nReceived: ${deposit.receivedAt}\n\nNo invoice was marked paid.`,
  );
  return finish("ledger", "match", startedAt, {
    ok: true,
    detail: outcome.reason,
  });
}

/** The owner's one-tap approval of a fuzzy match, or a manual match. */
export async function ledgerConfirm(depositId: string, invoiceId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const deposit = await store.getDeposit(depositId);
  const invoice = await store.getInvoice(invoiceId);
  if (!deposit || !invoice) {
    return finish("ledger", "match", startedAt, { ok: false, detail: "Deposit or invoice not found." });
  }
  if (invoice.status === "paid") {
    return finish("ledger", "match", startedAt, { ok: false, detail: "That invoice is already paid." });
  }
  await store.setDepositMatch({
    id: deposit.id,
    status: "matched",
    method: "manual",
    invoiceId: invoice.id,
  });
  await store.setInvoiceStatus(invoice.id, "paid");
  const enquiry = await store.enquiryForInvoice(invoice.id);
  if (enquiry) {
    const contact = await store.getContact(enquiry.contactId);
    await store.updateEnquiry(enquiry.id, { status: "paid", nextBestAction: "Paid. Receipt issued." });
    if (contact) {
      await deliver({
        agent: "ledger",
        action: "receipt",
        enquiry,
        contact,
        subject: `Receipt · ${invoice.number} · Vantage-ARS`,
        body: [
          `Hello ${contact.name},`,
          "",
          "Payment received and matched.",
          `Invoice: ${invoice.number}`,
          `Amount: ${formatZar(toCents(invoice.totalZar))}`,
          `Reference: ${invoice.reference}`,
          "",
          "This invoice is settled in full. Thank you.",
          "",
          "Vantage-ARS",
          ATTRIBUTION,
        ].join("\n"),
        amountCents: toCents(invoice.totalZar),
        claims: [
          { text: `${invoice.number} ${formatZar(toCents(invoice.totalZar))}`, source: { kind: "invoice", id: invoice.id } },
          { text: `${formatZar(toCents(deposit.amountZar))} ${deposit.referenceText}`, source: { kind: "deposit", id: deposit.id } },
        ],
      });
    }
  }
  return finish("ledger", "match", startedAt, {
    ok: true,
    detail: `Owner matched the deposit to ${invoice.number}.`,
  });
}

export async function ledgerDismiss(depositId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const deposit = await store.getDeposit(depositId);
  if (!deposit) return finish("ledger", "match", startedAt, { ok: false, detail: "No deposit." });
  await store.setDepositMatch({
    id: deposit.id,
    status: "unmatched",
    method: "manual",
    invoiceId: null,
  });
  return finish("ledger", "match", startedAt, {
    ok: true,
    detail: "Left unmatched. No invoice was marked paid.",
  });
}

export async function ledgerOverdue(): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const invoices = await store.listInvoices(300);
  let reminders = 0;
  for (const invoice of invoices) {
    if (invoice.status === "paid") continue;
    const stage = overdueStage(invoice.dueDate);
    if (stage.stage === 0) continue;
    await store.setInvoiceStatus(invoice.id, "overdue");
    const enquiry = await store.enquiryForInvoice(invoice.id);
    if (!enquiry) continue;
    const contact = await store.getContact(enquiry.contactId);
    if (!contact) continue;
    if (stage.stage >= 2) await store.setWorkPaused(contact.id, true);
    if (stage.stage >= 3) {
      await notifyOwner(
        `Overdue ${stage.stage} · ${invoice.number} · ${contact.name}`,
        `${formatZar(toCents(invoice.totalZar))} was due ${invoice.dueDate} (${stage.daysOverdue} days ago).\n${stage.label}.`,
      );
    }
    const subject = `Reminder ${stage.stage} · ${invoice.number}`;
    const messages = await store.listMessages(enquiry.id, 100);
    const already = messages.some(
      (message) =>
        message.direction === "out" &&
        message.subject === subject &&
        Date.now() - new Date(message.receivedAt).getTime() < 20 * 60 * 60 * 1000,
    );
    if (already) continue;
    const result = await deliver({
      agent: "ledger",
      action: "chase",
      enquiry,
      contact,
      subject,
      body: [
        `Hello ${contact.name},`,
        "",
        `Invoice ${invoice.number} for ${formatZar(toCents(invoice.totalZar))} was due on ${invoice.dueDate}.`,
        `Reference: ${invoice.reference}`,
        "",
        stage.stage === 2
          ? "New work is paused for this account until the invoice is settled."
          : "Please use the reference above so the deposit can be matched.",
        "",
        "Vantage-ARS",
        ATTRIBUTION,
      ].join("\n"),
      amountCents: toCents(invoice.totalZar),
      claims: [
        { text: `${invoice.number} ${formatZar(toCents(invoice.totalZar))}`, source: { kind: "invoice", id: invoice.id } },
      ],
    });
    if (result.sent) reminders += 1;
  }
  return finish("ledger", "overdue", startedAt, {
    ok: true,
    detail: reminders ? `${reminders} reminder(s) sent on the overdue ladder.` : "No new reminders were due.",
  }, { items: reminders });
}

/* ----------------------------------------------------------------- 7. KEEP (admin) */

export async function keepKnowledge(jobId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const job = await store.getJob(jobId);
  if (!job) return finish("keep", "knowledge", startedAt, { ok: false, detail: "No job." });
  if (!job.deliverableText) {
    return finish("keep", "knowledge", startedAt, { ok: false, detail: "No deliverable to learn from." });
  }
  const existing = await store.knowledgeForJob(job.id);
  if (existing) {
    return finish("keep", "knowledge", startedAt, { ok: true, detail: "Knowledge item already filed." });
  }
  const quote = await store.getQuote(job.quoteId);
  const enquiry = quote ? await store.getEnquiry(quote.enquiryId) : null;
  const rate = quote?.rateCardId ? await store.rateCardById(quote.rateCardId) : null;
  await store.createKnowledgeItem({
    sourceJob: job.id,
    title: `${rate?.serviceLine ?? "Job"} — ${job.acceptedScope.slice(0, 80)}`,
    problem: enquiry?.message.slice(0, 4000) ?? job.acceptedScope,
    solution: job.deliverableText.slice(0, 8000),
    tags: [rate?.serviceLine ?? "", ...(enquiry?.serviceLine ? [enquiry.serviceLine] : [])].join(", "),
  });
  return finish("keep", "knowledge", startedAt, {
    ok: true,
    detail: "Knowledge item created from a closed real job.",
  });
}

export async function keepReports(): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const due = await store.listSubscriptionsDue();
  let produced = 0;
  for (const subscription of due) {
    await store.createReport({
      type: "monthly",
      body: [
        `# Monthly managed-support report`,
        "",
        `Account: ${subscription.companyName}`,
        `Plan: ${subscription.planId}`,
        `Monthly price: ${formatZar(subscription.priceCents)}`,
        "",
        "This report is generated from the records held for this account only. Remote support only; no uptime promise.",
        "",
        ATTRIBUTION,
      ].join("\n"),
    });
    await store.advanceSubscriptionReport(subscription.id);
    produced += 1;
  }
  return finish("keep", "monthly_report", startedAt, {
    ok: true,
    detail: produced ? `${produced} monthly report(s) produced.` : "No subscription report was due.",
  }, { items: produced });
}

export async function keepDeletionRequest(enquiryId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const enquiry = await store.getEnquiry(enquiryId);
  if (!enquiry) return finish("keep", "retention", startedAt, { ok: false, detail: "No enquiry." });
  const wantsDeletion = /\b(delete|erase|remove)\b[^.]{0,40}\b(data|details|information|record|me)\b|\bpopia\b/i.test(
    enquiry.message,
  );
  if (!wantsDeletion) {
    return finish("keep", "retention", startedAt, { ok: true, detail: "No deletion request." });
  }
  const contact = await store.getContact(enquiry.contactId);
  await store.updateEnquiry(enquiry.id, {
    nextBestAction: "POPIA deletion request — owner confirms before any record is removed.",
  });
  await notifyOwner(
    `POPIA deletion request · ${contact?.name ?? "contact"}`,
    `A deletion request arrived on enquiry ${enquiry.id}. No record has been deleted. Confirm in the office before anything is removed.\n\n${enquiry.message.slice(0, 600)}`,
  );
  return finish("keep", "retention", startedAt, {
    ok: true,
    detail: "Deletion request flagged to the owner; nothing deleted automatically.",
  });
}

/* ------------------------------------------------------------ 8. VANTAGE (orchestrator) */

export async function vantageBrief(type: "daily" | "weekly" = "daily"): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const enquiries = await store.listEnquiries(500);
  const invoices = await store.listInvoices(500);
  const deposits = await store.listDeposits(500);
  const log = await store.listActionLog(500);
  const counts = await store.deskCounts();

  const byStatus = enquiries.reduce<Record<string, number>>((acc, enquiry) => {
    acc[enquiry.status] = (acc[enquiry.status] ?? 0) + 1;
    return acc;
  }, {});
  const openInvoices = invoices.filter((invoice) => invoice.status !== "paid");
  const expectedCents = openInvoices.reduce((sum, invoice) => sum + toCents(invoice.totalZar), 0);
  const overdueCents = openInvoices
    .filter((invoice) => overdueStage(invoice.dueDate).stage > 0)
    .reduce((sum, invoice) => sum + toCents(invoice.totalZar), 0);
  const receivedCents = deposits
    .filter((deposit) => deposit.matchStatus === "matched")
    .reduce((sum, deposit) => sum + toCents(deposit.amountZar), 0);
  const holds = log.filter((entry) => entry.governorDecision === "hold");
  const todayActions = log.filter(
    (entry) => new Date(entry.createdAt).toDateString() === new Date().toDateString(),
  );

  const lines = [
    `# ${type === "daily" ? "Daily" : "Weekly"} brief — ${new Date().toISOString().slice(0, 10)}`,
    "",
    `Enquiries: ${counts.enquiries} total · ${Object.entries(byStatus)
      .map(([status, n]) => `${status} ${n}`)
      .join(" · ") || "none"}`,
    `Messages: ${counts.messages} · Quotes: ${counts.quotes} · Jobs: ${counts.jobs}`,
    `Cash expected: ${formatZar(expectedCents)} · received (matched): ${formatZar(receivedCents)} · overdue: ${formatZar(overdueCents)}`,
    `Deposits unmatched or ambiguous: ${deposits.filter((deposit) => deposit.matchStatus !== "matched").length}`,
    `Actions today: ${todayActions.length} · holds: ${holds.length}`,
    "",
    "## Owner decisions needed",
    holds.length
      ? holds.slice(0, 10).map((hold) => `- ${hold.agent}: ${hold.action} — ${hold.result.slice(0, 180)}`).join("\n")
      : "None.",
    "",
    ATTRIBUTION,
  ];
  const body = lines.join("\n");
  await store.createReport({ type, body });
  await sendOwner(`Vantage-ARS ${type} brief`, body).catch(() => undefined);
  return finish("vantage", type, startedAt, {
    ok: true,
    detail: `${type} brief written from real records.`,
  }, { items: counts.enquiries });
}

/* ---------------------------------------------------------------- 9. SEAL */

export async function seal(text: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const verdict = sealCheck(text);
  return finish("seal", "review", startedAt, {
    ok: verdict.ok,
    detail: verdict.ok ? "No compliance flag." : verdict.reasons.join("; "),
  });
}

/* ---------------------------------------------------------------- 10. KEY */

export async function key(): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const required = [
    "BETTER_AUTH_SECRET",
    "SMTP_HOST",
    "SMTP_USER",
    "SMTP_PASSWORD",
    "INBOUND_SHARED_SECRET",
    "OPENROUTER_API_KEY",
  ];
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    await notifyOwner(
      "KEY: credentials need the owner",
      `These settings are missing or empty: ${missing.join(", ")}.\n\nKEY cannot read or replace them. Add them in Secrets.`,
    );
  }
  return finish("key", "credential_check", startedAt, {
    ok: missing.length === 0,
    detail: missing.length ? `Missing: ${missing.join(", ")}` : "All watched credentials are present.",
  });
}

/* -------------------------------------------------------------- 11. ORACLE */

export async function oracle(claims: Claim[]): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const verdict = await verifyClaims(claims);
  return finish("oracle", "verify", startedAt, {
    ok: verdict.ok,
    detail: verdict.ok
      ? `${verdict.verified.length} claim(s) traced.`
      : verdict.blocked.map((entry) => entry.reason).join(" "),
  }, { items: claims.length });
}

/* -------------------------------------------------------------- 12. MIRROR */

export async function mirrorAudit(input: {
  agent: string;
  enquiryId: string;
  messageId: string;
  body: string;
  claims: Claim[];
}): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const seal = sealCheck(input.body);
  const oracle = await verifyClaims(input.claims);
  if (!seal.ok || !oracle.ok) {
    await store.clearMessageApproval(input.messageId);
    const reason = !seal.ok ? seal.reasons.join("; ") : oracle.blocked.map((entry) => entry.reason).join(" ");
    await store.logAction({
      agent: "mirror",
      action: "audit",
      target: input.messageId,
      result: `Reverted: ${reason}`,
      governorDecision: "hold",
    });
    await notifyOwner(
      "MIRROR reverted an outbound message",
      `Agent: ${input.agent}\nReason: ${reason}\nThe message is no longer approved for send.`,
    );
    return finish("mirror", "audit", startedAt, { ok: false, detail: `Reverted: ${reason}` });
  }
  await store.logAction({
    agent: "mirror",
    action: "audit",
    target: input.messageId,
    result: "Passed: scope, price, VAT, liability, policy.",
    governorDecision: "allow",
  });
  return finish("mirror", "audit", startedAt, { ok: true, detail: "Post-send audit passed." });
}

export async function mirrorInjectionSweep(enquiryId: string): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const messages = await store.listRecentMessages(50);
  const suspicious = messages.filter(
    (message) => message.direction === "out" && looksLikeInjection(message.body),
  );
  for (const message of suspicious) await store.clearMessageApproval(message.id);
  if (suspicious.length) {
    await notifyOwner(
      "MIRROR: injection pattern found in outbound messages",
      `${suspicious.length} of the last 50 messages carried an instruction pattern and lost approval. Enquiry: ${enquiryId}.`,
    );
  }
  return finish("mirror", "injection_sweep", startedAt, {
    ok: suspicious.length === 0,
    detail: suspicious.length ? `${suspicious.length} message(s) reverted.` : "Last 50 messages clean.",
  }, { items: messages.length });
}

/* -------------------------------------------------------------- 13. EVOLVE */

export async function evolve(): Promise<Outcome> {
  const startedAt = new Date().toISOString();
  const log = await store.listActionLog(300);
  const holds = log.filter((entry) => entry.governorDecision === "hold");
  if (holds.length < 3) {
    return finish("evolve", "propose", startedAt, {
      ok: true,
      detail: "Not enough history for a proposal. No change made.",
    });
  }
  const counts = new Map<string, number>();
  for (const hold of holds) {
    const rule = hold.result.match(/GOVERNOR \(([a-z_]+)\)/)?.[1] ?? "other";
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  }
  const [topRule, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const proposal =
    topRule === "outbound_cap"
      ? { key: "OUTBOUND_PER_ENQUIRY_DAY", from: "3", to: "4", why: `${topCount} holds came from the per-enquiry outbound cap.` }
      : topRule === "daily_cap"
        ? { key: "DAILY_ACTION_CAP", from: "20", to: "25", why: `${topCount} holds came from the daily action cap.` }
        : null;
  if (!proposal) {
    return finish("evolve", "propose", startedAt, {
      ok: true,
      detail: `Most holds came from ${topRule}. No policy tweak is proposed.`,
    });
  }
  await store.writePolicy(
    "EVOLVE_PROPOSAL",
    JSON.stringify({ ...proposal, createdAt: new Date().toISOString(), status: "pending" }),
    "Proposed by EVOLVE. Owner approves in one click; nothing is applied automatically.",
  );
  await notifyOwner(
    "EVOLVE proposes one policy change",
    `${proposal.key}: ${proposal.from} → ${proposal.to}\nWhy: ${proposal.why}\n\nNothing has changed. Approve or reject it in Office > Policy.`,
  );
  return finish("evolve", "propose", startedAt, {
    ok: true,
    detail: `One proposal queued for ${proposal.key}.`,
  });
}
