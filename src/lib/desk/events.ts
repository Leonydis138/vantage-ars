/**
 * events.ts — event-driven first, queue runner as fallback.
 *
 * Every create or status change on an Enquiry, Message, Quote, Job, Invoice or
 * Deposit writes a desk event and starts a drain immediately. The ten-minute
 * cron calls the same drain, so a missed in-process run is picked up later.
 */

import { stamped } from "./brand.ts";
import { sendOwner } from "./mail.ts";
import { parseBankAlert, parseStatementCsv } from "./parser.ts";
import * as store from "./store.server.ts";
import {
  close,
  desk,
  evolve,
  foyer,
  forge,
  keepKnowledge,
  keepReports,
  key,
  ledgerInvoice,
  ledgerMatch,
  ledgerOverdue,
  signal,
  vantageBrief,
} from "./agents.ts";
import type { Channel } from "./types.ts";

export async function emit(type: string, entity: string, entityId: string): Promise<void> {
  await store.insertEvent({ type, entity, entityId });
  scheduleDrain();
}

let scheduled = false;

function scheduleDrain(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    void drain().catch(() => undefined);
  }, 0);
}

let draining: Promise<number> | null = null;

export function drain(): Promise<number> {
  if (!draining) {
    draining = runDrain().finally(() => {
      draining = null;
    });
  }
  return draining;
}

async function runDrain(): Promise<number> {
  const events = await store.pendingEvents(50);
  let processed = 0;
  for (const event of events) {
    try {
      await dispatch(event.type, event.entityId);
      await store.markEvent(event.id);
      processed += 1;
    } catch (error) {
      await store.markEvent(
        event.id,
        error instanceof Error ? error.message : "The event could not be processed.",
      );
    }
  }
  return processed;
}

async function dispatch(type: string, entityId: string): Promise<void> {
  switch (type) {
    case "enquiry.created": {
      await foyer(entityId);
      await signal(entityId);
      const enquiry = await store.getEnquiry(entityId);
      if (!enquiry) return;
      if (enquiry.status === "qualified") {
        const quotes = await store.listQuotes(300);
        if (!quotes.some((quote) => quote.enquiryId === entityId)) await close(entityId);
      }
      if (/\b(not working|down|outage|error|broken|fail(ed|ing)?)\b/i.test(enquiry.message)) {
        await desk(entityId);
      }
      return;
    }
    case "enquiry.inbound":
      await foyer(entityId);
      await signal(entityId);
      return;
    case "quote.accepted": {
      const quote = await store.getQuote(entityId);
      if (!quote) return;
      let job = await store.getJobByQuote(quote.id);
      if (!job) {
        job = await store.createJob({ quoteId: quote.id, acceptedScope: quote.scope });
        await store.updateEnquiry(quote.enquiryId, {
          status: "in_progress",
          nextBestAction: "Accepted in writing. FORGE delivers inside the accepted scope.",
        });
      }
      await forge(job.id);
      await ledgerInvoice(job.id);
      return;
    }
    case "job.delivered":
      await ledgerInvoice(entityId);
      return;
    case "job.closed":
      await keepKnowledge(entityId);
      return;
    case "deposit.received":
      await ledgerMatch(entityId);
      return;
    case "message.inbound": {
      const message = await store.listMessages(entityId, 1);
      if (message.length) await foyer(message[0].enquiryId);
      return;
    }
    default:
      return;
  }
}

/* -------------------------------------------------------------------- intake */

export async function intakeEnquiry(input: {
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  channel: Channel;
  message: string;
  subject?: string;
  headers?: string;
  consentToContact?: boolean;
}): Promise<{ contactId: string; enquiryId: string }> {
  const contact = await store.upsertContact({
    name: input.name,
    email: input.email,
    phone: input.phone ?? null,
    company: input.company ?? null,
    source: input.channel,
    consentToContact: input.consentToContact ?? true,
  });
  const enquiry = await store.createEnquiry({
    contactId: contact.id,
    message: input.message,
    channel: input.channel,
  });
  await store.addMessage({
    enquiryId: enquiry.id,
    direction: "in",
    channel: input.channel,
    subject: input.subject ?? "",
    body: input.message,
    headers: input.headers ?? "",
  });
  await emit("enquiry.created", "enquiry", enquiry.id);
  return { contactId: contact.id, enquiryId: enquiry.id };
}

/** A website payment notice is a CLAIM only: no Deposit, no paid invoice. */
export async function recordPaymentClaim(input: {
  name: string;
  email: string;
  reference: string;
  amount: string;
}): Promise<{ enquiryId: string }> {
  const contact = await store.upsertContact({
    name: input.name,
    email: input.email,
    source: "payment",
    consentToContact: true,
  });
  const message = `Payment notice claim. Reference: ${input.reference}. Amount claimed: ${input.amount}. No deposit has been observed and no invoice is marked paid.`;
  const enquiry = await store.createEnquiry({
    contactId: contact.id,
    message,
    channel: "payment",
  });
  await store.updateEnquiry(enquiry.id, {
    flags: ["payment_claim"],
    nextBestAction: "Claim only. LEDGER waits for the bank to show the deposit.",
  });
  await store.addMessage({
    enquiryId: enquiry.id,
    direction: "in",
    channel: "payment",
    subject: `Payment notice ${input.reference}`,
    body: message,
  });
  await sendOwner(
    "Payment notice claim (no money observed)",
    stamped(
      `${input.name} <${input.email}> says they paid ${input.amount} with reference ${input.reference}.\n\nThis is a claim only. No deposit exists and no invoice was marked paid. The bank feed decides.`,
    ),
  ).catch(() => undefined);
  return { enquiryId: enquiry.id };
}

/* ------------------------------------------------------------ deposit sources */

export async function recordDepositAlert(
  text: string,
  sourceMessage = "bank alert",
): Promise<{ ok: boolean; depositId?: string; reason?: string }> {
  const parsed = parseBankAlert(text);
  if (!parsed.ok) {
    await store.recordToolResult({
      toolName: "bank_alert_unparsed",
      input: sourceMessage,
      output: `${parsed.reason}\n${text.slice(0, 2000)}`,
    });
    await sendOwner(
      "A bank alert could not be read",
      stamped(`${parsed.reason}\n\nRaw alert kept for the owner:\n${text.slice(0, 1200)}`),
    ).catch(() => undefined);
    return { ok: false, reason: parsed.reason };
  }
  const deposit = await store.createDeposit({
    sourceMessage,
    amountCents: parsed.amountCents,
    reference: parsed.reference,
    receivedAt: parsed.receivedAt,
    raw: text,
  });
  await emit("deposit.received", "deposit", deposit.id);
  return { ok: true, depositId: deposit.id };
}

export async function importStatementCsv(
  csv: string,
  sourceMessage = "statement csv",
): Promise<{ imported: number; rejected: { line: number; reason: string }[] }> {
  const parsed = parseStatementCsv(csv);
  for (const row of parsed.rows) {
    const deposit = await store.createDeposit({
      sourceMessage,
      amountCents: row.amountCents,
      reference: row.reference,
      receivedAt: row.date,
      raw: `${row.date} ${row.description}`,
    });
    await emit("deposit.received", "deposit", deposit.id);
  }
  return { imported: parsed.rows.length, rejected: parsed.rejected };
}

/* ---------------------------------------------------------------- queue tick */

export async function runDeskTick(): Promise<{
  drained: number;
  daily: boolean;
  weekly: boolean;
  keyChecked: boolean;
}> {
  const drained = await drain();
  await ledgerOverdue();
  await keepReports();

  const today = new Date().toISOString().slice(0, 10);
  const daily = await store.latestReport("daily");
  const dailyWritten = !daily || daily.createdAt.slice(0, 10) !== today;
  if (dailyWritten) await vantageBrief("daily");

  const weekly = await store.latestReport("weekly");
  const weeklyDue = !weekly || Date.now() - new Date(weekly.createdAt).getTime() > 7 * 86_400_000;
  if (weeklyDue) {
    await vantageBrief("weekly");
    await evolve();
  }

  const keyChecked = (await store.countAgentRunsToday("key")) === 0;
  if (keyChecked) await key();

  return { drained, daily: dailyWritten, weekly: weeklyDue, keyChecked };
}
