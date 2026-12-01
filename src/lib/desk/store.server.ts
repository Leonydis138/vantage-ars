/**
 * store.server.ts — reads and writes for the v2 desk records.
 *
 * Server-only. Every insert is driven by a real event; nothing here fabricates
 * a customer, an enquiry, a deposit or a report.
 */

import { randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { toCents, toZar } from "./money.ts";
import type {
  AgentRunRecord,
  Channel,
  Contact,
  Deposit,
  DeskEvent,
  Enquiry,
  EnquiryStatus,
  Invoice,
  InvoiceLine,
  InvoiceStatus,
  Job,
  JobStatus,
  KnowledgeItem,
  MatchMethod,
  MatchStatus,
  Message,
  Quote,
  QuoteStatus,
  RateCard,
  Report,
  ToolResult,
} from "./types.ts";

type Row = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : String(value ?? ""));
const nullableText = (value: unknown): string | null =>
  value === null || value === undefined ? null : text(value);
const integer = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
};
const decimal = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

function contactFrom(row: Row): Contact {
  return {
    id: text(row.id),
    name: text(row.name),
    email: text(row.email),
    phone: nullableText(row.phone),
    company: nullableText(row.company),
    source: text(row.source) as Channel,
    consentToContact: row.consent_to_contact === true,
    trustScore: integer(row.trust_score),
    workPaused: row.work_paused === true,
    createdAt: text(row.created_at),
  };
}

function enquiryFrom(row: Row): Enquiry {
  let flags: string[] = [];
  try {
    const parsed = JSON.parse(text(row.flags) || "[]");
    if (Array.isArray(parsed)) flags = parsed.map(String);
  } catch {
    flags = [];
  }
  return {
    id: text(row.id),
    contactId: text(row.contact_id),
    serviceLine: nullableText(row.service_line),
    startedWhen: text(row.started_when),
    message: text(row.message),
    channel: text(row.channel) as Channel,
    status: text(row.status) as EnquiryStatus,
    score: integer(row.score),
    urgency: text(row.urgency) as Enquiry["urgency"],
    technicalComplexity: text(row.technical_complexity) as Enquiry["technicalComplexity"],
    riskScore: integer(row.risk_score),
    nextBestAction: nullableText(row.next_best_action),
    confidence: decimal(row.confidence),
    flags,
    createdAt: text(row.created_at),
  };
}

function messageFrom(row: Row): Message {
  return {
    id: text(row.id),
    enquiryId: text(row.enquiry_id),
    direction: text(row.direction) as Message["direction"],
    channel: text(row.channel) as Channel,
    subject: text(row.subject),
    body: text(row.body),
    headers: text(row.headers),
    receivedAt: text(row.received_at),
    agent: nullableText(row.agent),
    approvedBy: nullableText(row.approved_by),
  };
}

function rateCardFrom(row: Row): RateCard {
  return {
    id: text(row.id),
    serviceLine: text(row.service_line),
    unit: text(row.unit),
    priceZar: row.price_zar === null || row.price_zar === undefined ? null : decimal(row.price_zar),
    scopeText: text(row.scope_text),
    exclusions: text(row.exclusions),
    vatRule: text(row.vat_rule),
    active: row.active === true,
  };
}

function quoteFrom(row: Row): Quote {
  return {
    id: text(row.id),
    enquiryId: text(row.enquiry_id),
    number: text(row.number),
    rateCardId: nullableText(row.rate_card_id),
    scope: text(row.scope),
    hours: decimal(row.hours),
    totalZar: decimal(row.total_zar),
    vatZar: decimal(row.vat_zar),
    validUntil: nullableText(row.valid_until),
    status: text(row.status) as QuoteStatus,
    acceptedAt: nullableText(row.accepted_at),
    acceptanceMessage: nullableText(row.acceptance_message),
    createdAt: text(row.created_at),
  };
}

function jobFrom(row: Row): Job {
  return {
    id: text(row.id),
    quoteId: text(row.quote_id),
    status: text(row.status) as JobStatus,
    acceptedScope: text(row.accepted_scope),
    deliverableText: nullableText(row.deliverable_text),
    deliverableHash: nullableText(row.deliverable_hash),
    deliverableVersion: integer(row.deliverable_version),
    hoursLogged: decimal(row.hours_logged),
    completedAt: nullableText(row.completed_at),
    createdAt: text(row.created_at),
  };
}

function invoiceFrom(row: Row): Invoice {
  let lines: InvoiceLine[] = [];
  try {
    const parsed = JSON.parse(text(row.lines) || "[]");
    if (Array.isArray(parsed)) lines = parsed as InvoiceLine[];
  } catch {
    lines = [];
  }
  return {
    id: text(row.id),
    jobId: text(row.job_id),
    number: text(row.number),
    lines,
    totalZar: decimal(row.total_zar),
    vatZar: decimal(row.vat_zar),
    dueDate: text(row.due_date),
    status: text(row.status) as InvoiceStatus,
    reference: text(row.reference),
    createdAt: text(row.created_at),
  };
}

function depositFrom(row: Row): Deposit {
  return {
    id: text(row.id),
    sourceMessage: nullableText(row.source_message),
    amountZar: decimal(row.amount_zar),
    referenceText: text(row.reference_text),
    receivedAt: text(row.received_at),
    matchedInvoice: nullableText(row.matched_invoice),
    matchStatus: text(row.match_status) as MatchStatus,
    matchMethod: text(row.match_method) as MatchMethod,
    raw: text(row.raw),
    createdAt: text(row.created_at),
  };
}

/* ------------------------------------------------------------------ contacts */

export async function findContactByEmail(email: string): Promise<Contact | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from contacts where lower(email) = lower($1)", [email]);
  return row ? contactFrom(row) : null;
}

export async function upsertContact(input: {
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  source: Channel;
  consentToContact: boolean;
}): Promise<Contact> {
  const sql = await getSql();
  const existing = await findContactByEmail(input.email);
  if (existing) {
    await sql.query(
      `update contacts set name = $2, phone = coalesce($3, phone), company = coalesce($4, company),
         consent_to_contact = consent_to_contact or $5, updated_at = now() where id = $1`,
      [existing.id, input.name, input.phone ?? null, input.company ?? null, input.consentToContact],
    );
    const row = await sql.one<Row>("select * from contacts where id = $1", [existing.id]);
    return contactFrom(row as Row);
  }
  const id = randomUUID();
  await sql.query(
    `insert into contacts (id, name, email, phone, company, source, consent_to_contact)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      input.name,
      input.email,
      input.phone ?? null,
      input.company ?? null,
      input.source,
      input.consentToContact,
    ],
  );
  const row = await sql.one<Row>("select * from contacts where id = $1", [id]);
  return contactFrom(row as Row);
}

export async function getContact(id: string): Promise<Contact | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from contacts where id = $1", [id]);
  return row ? contactFrom(row) : null;
}

export async function setWorkPaused(id: string, paused: boolean): Promise<void> {
  const sql = await getSql();
  await sql.query("update contacts set work_paused = $2, updated_at = now() where id = $1", [
    id,
    paused,
  ]);
}

export async function setContactTrust(id: string, trustScore: number): Promise<void> {
  const sql = await getSql();
  await sql.query("update contacts set trust_score = $2, updated_at = now() where id = $1", [
    id,
    Math.max(0, Math.min(100, Math.round(trustScore))),
  ]);
}

export async function listContacts(limit = 200): Promise<Contact[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from contacts order by created_at desc limit $1", [limit]);
  return rows.map(contactFrom);
}

/* ----------------------------------------------------------------- enquiries */

export async function createEnquiry(input: {
  contactId: string;
  serviceLine?: string | null;
  message: string;
  channel: Channel;
  startedWhen?: string;
}): Promise<Enquiry> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query(
    `insert into enquiries (id, contact_id, service_line, started_when, message, channel)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      input.contactId,
      input.serviceLine ?? null,
      input.startedWhen ?? new Date().toISOString(),
      input.message,
      input.channel,
    ],
  );
  const row = await sql.one<Row>("select * from enquiries where id = $1", [id]);
  return enquiryFrom(row as Row);
}

export async function getEnquiry(id: string): Promise<Enquiry | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from enquiries where id = $1", [id]);
  return row ? enquiryFrom(row) : null;
}

export async function listEnquiries(limit = 200): Promise<Enquiry[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from enquiries order by started_when desc limit $1", [
    limit,
  ]);
  return rows.map(enquiryFrom);
}

export async function updateEnquiry(
  id: string,
  patch: Partial<{
    status: EnquiryStatus;
    serviceLine: string | null;
    score: number;
    urgency: Enquiry["urgency"];
    technicalComplexity: Enquiry["technicalComplexity"];
    riskScore: number;
    nextBestAction: string | null;
    confidence: number;
    flags: string[];
  }>,
): Promise<void> {
  const sql = await getSql();
  const sets: string[] = [];
  const values: unknown[] = [id];
  const add = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };
  if (patch.status !== undefined) add("status", patch.status);
  if (patch.serviceLine !== undefined) add("service_line", patch.serviceLine);
  if (patch.score !== undefined) add("score", Math.max(0, Math.min(100, Math.round(patch.score))));
  if (patch.urgency !== undefined) add("urgency", patch.urgency);
  if (patch.technicalComplexity !== undefined)
    add("technical_complexity", patch.technicalComplexity);
  if (patch.riskScore !== undefined)
    add("risk_score", Math.max(0, Math.min(100, Math.round(patch.riskScore))));
  if (patch.nextBestAction !== undefined) add("next_best_action", patch.nextBestAction);
  if (patch.confidence !== undefined)
    add("confidence", Math.max(0, Math.min(1, patch.confidence)));
  if (patch.flags !== undefined) add("flags", JSON.stringify(patch.flags));
  if (!sets.length) return;
  await sql.query(`update enquiries set ${sets.join(", ")}, updated_at = now() where id = $1`, values);
}

/* ------------------------------------------------------------------ messages */

export async function addMessage(input: {
  enquiryId: string;
  direction: "in" | "out";
  channel: Channel;
  subject?: string;
  body: string;
  headers?: string;
  receivedAt?: string;
  agent?: string | null;
  approvedBy?: string | null;
}): Promise<Message> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query(
    `insert into messages (id, enquiry_id, direction, channel, subject, body, headers, received_at, agent, approved_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      input.enquiryId,
      input.direction,
      input.channel,
      input.subject ?? "",
      input.body,
      input.headers ?? "",
      input.receivedAt ?? new Date().toISOString(),
      input.agent ?? null,
      input.approvedBy ?? null,
    ],
  );
  const row = await sql.one<Row>("select * from messages where id = $1", [id]);
  return messageFrom(row as Row);
}

export async function listMessages(enquiryId: string, limit = 100): Promise<Message[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select * from messages where enquiry_id = $1 order by received_at asc limit $2",
    [enquiryId, limit],
  );
  return rows.map(messageFrom);
}

export async function listRecentMessages(limit = 100): Promise<Message[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from messages order by received_at desc limit $1", [limit]);
  return rows.map(messageFrom);
}

export async function countOutboundToday(enquiryId: string): Promise<number> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    `select count(*)::int as n from messages
     where enquiry_id = $1 and direction = 'out' and received_at >= date_trunc('day', now())`,
    [enquiryId],
  );
  return integer(row?.n);
}

/* ----------------------------------------------------------------- rate card */

export async function listRateCards(): Promise<RateCard[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from rate_cards order by service_line asc");
  return rows.map(rateCardFrom);
}

export async function rateCardForLine(serviceLine: string): Promise<RateCard | null> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    "select * from rate_cards where lower(service_line) = lower($1) and active = true",
    [serviceLine],
  );
  return row ? rateCardFrom(row) : null;
}

export async function rateCardById(id: string): Promise<RateCard | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from rate_cards where id = $1", [id]);
  return row ? rateCardFrom(row) : null;
}

/* -------------------------------------------------------------------- quotes */

async function nextNumber(table: "quotes" | "invoices"): Promise<number> {
  const sql = await getSql();
  const row = await sql.one<Row>(`select count(*)::int as n from ${table}`, []);
  let candidate = integer(row?.n) + 1;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const exists = await sql.one<Row>(`select 1 as hit from ${table} where number = $1`, [
      table === "quotes"
        ? `VA-Q-${String(candidate).padStart(4, "0")}`
        : `VA-${String(candidate).padStart(4, "0")}`,
    ]);
    if (!exists) return candidate;
    candidate += 1;
  }
  throw new Error("Could not allocate a document number.");
}

export async function createQuote(input: {
  enquiryId: string;
  rateCardId: string | null;
  scope: string;
  hours: number;
  totalCents: number;
  vatCents: number;
  validUntil: string;
}): Promise<Quote> {
  const sql = await getSql();
  const sequence = await nextNumber("quotes");
  const id = randomUUID();
  const number = `VA-Q-${String(sequence).padStart(4, "0")}`;
  await sql.query(
    `insert into quotes (id, enquiry_id, number, rate_card_id, scope, hours, total_zar, vat_zar, valid_until, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft')`,
    [
      id,
      input.enquiryId,
      number,
      input.rateCardId,
      input.scope,
      input.hours,
      toZar(input.totalCents),
      toZar(input.vatCents),
      input.validUntil,
    ],
  );
  const row = await sql.one<Row>("select * from quotes where id = $1", [id]);
  return quoteFrom(row as Row);
}

export async function listQuotes(limit = 200): Promise<Quote[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from quotes order by created_at desc limit $1", [limit]);
  return rows.map(quoteFrom);
}

export async function getQuote(id: string): Promise<Quote | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from quotes where id = $1", [id]);
  return row ? quoteFrom(row) : null;
}

export async function updateQuoteStatus(
  id: string,
  status: QuoteStatus,
  accepted?: { message: string },
): Promise<void> {
  const sql = await getSql();
  await sql.query(
    `update quotes set status = $2,
       accepted_at = case when $2 = 'accepted' then now() else accepted_at end,
       acceptance_message = coalesce($3, acceptance_message),
       updated_at = now()
     where id = $1`,
    [id, status, accepted?.message ?? null],
  );
}

/* ---------------------------------------------------------------------- jobs */

export async function createJob(input: {
  quoteId: string;
  acceptedScope: string;
}): Promise<Job> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query(
    `insert into jobs (id, quote_id, status, accepted_scope) values ($1, $2, 'accepted', $3)`,
    [id, input.quoteId, input.acceptedScope],
  );
  const row = await sql.one<Row>("select * from jobs where id = $1", [id]);
  return jobFrom(row as Row);
}

export async function getJob(id: string): Promise<Job | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from jobs where id = $1", [id]);
  return row ? jobFrom(row) : null;
}

export async function getJobByQuote(quoteId: string): Promise<Job | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from jobs where quote_id = $1", [quoteId]);
  return row ? jobFrom(row) : null;
}

export async function listJobs(limit = 200): Promise<Job[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from jobs order by created_at desc limit $1", [limit]);
  return rows.map(jobFrom);
}

export async function saveDeliverable(input: {
  jobId: string;
  text: string;
  hash: string;
  version: number;
}): Promise<void> {
  const sql = await getSql();
  await sql.query(
    `update jobs set deliverable_text = $2, deliverable_hash = $3, deliverable_version = $4,
       status = 'delivered', completed_at = now(), updated_at = now() where id = $1`,
    [input.jobId, input.text, input.hash, input.version],
  );
}

export async function logHours(jobId: string, hours: number): Promise<void> {
  const sql = await getSql();
  await sql.query(
    "update jobs set hours_logged = hours_logged + $2, updated_at = now() where id = $1",
    [jobId, hours],
  );
}

/* ------------------------------------------------------------------ invoices */

export async function createInvoice(input: {
  jobId: string;
  lines: InvoiceLine[];
  totalCents: number;
  vatCents: number;
  dueDate: string;
}): Promise<Invoice> {
  const sql = await getSql();
  const sequence = await nextNumber("invoices");
  const id = randomUUID();
  const number = `VA-${String(sequence).padStart(4, "0")}`;
  await sql.query(
    `insert into invoices (id, job_id, number, lines, total_zar, vat_zar, due_date, status, reference)
     values ($1, $2, $3, $4, $5, $6, $7, 'sent', $3)`,
    [
      id,
      input.jobId,
      number,
      JSON.stringify(input.lines),
      toZar(input.totalCents),
      toZar(input.vatCents),
      input.dueDate,
    ],
  );
  const row = await sql.one<Row>("select * from invoices where id = $1", [id]);
  return invoiceFrom(row as Row);
}

export async function listInvoices(limit = 200): Promise<Invoice[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from invoices order by created_at desc limit $1", [limit]);
  return rows.map(invoiceFrom);
}

export async function getInvoice(id: string): Promise<Invoice | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from invoices where id = $1", [id]);
  return row ? invoiceFrom(row) : null;
}

export async function getInvoiceByJob(jobId: string): Promise<Invoice | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from invoices where job_id = $1", [jobId]);
  return row ? invoiceFrom(row) : null;
}

export async function setInvoiceStatus(id: string, status: InvoiceStatus): Promise<void> {
  const sql = await getSql();
  await sql.query("update invoices set status = $2, updated_at = now() where id = $1", [
    id,
    status,
  ]);
}

/* ------------------------------------------------------------------ deposits */

export async function createDeposit(input: {
  sourceMessage?: string | null;
  amountCents: number;
  reference: string;
  receivedAt: string;
  raw?: string;
}): Promise<Deposit> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query(
    `insert into deposits (id, source_message, amount_zar, reference_text, received_at, raw)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      input.sourceMessage ?? null,
      toZar(input.amountCents),
      input.reference,
      input.receivedAt,
      input.raw ?? "",
    ],
  );
  const row = await sql.one<Row>("select * from deposits where id = $1", [id]);
  return depositFrom(row as Row);
}

export async function getDeposit(id: string): Promise<Deposit | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from deposits where id = $1", [id]);
  return row ? depositFrom(row) : null;
}

export async function listDeposits(limit = 200): Promise<Deposit[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from deposits order by received_at desc limit $1", [limit]);
  return rows.map(depositFrom);
}

export async function setDepositMatch(input: {
  id: string;
  status: MatchStatus;
  method: MatchMethod;
  invoiceId: string | null;
}): Promise<void> {
  const sql = await getSql();
  await sql.query(
    "update deposits set match_status = $2, match_method = $3, matched_invoice = $4 where id = $1",
    [input.id, input.status, input.method, input.invoiceId],
  );
}

export async function priorDeposits(
  withinDays = 30,
  excludeId = "",
): Promise<{ amountCents: number; reference: string; receivedAt: string }[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `select amount_zar, reference_text, received_at from deposits
     where received_at >= now() - ($1 || ' days')::interval and id <> $2
     order by received_at desc`,
    [String(withinDays), excludeId],
  );
  return rows.map((row) => ({
    amountCents: toCents(row.amount_zar as string),
    reference: text(row.reference_text),
    receivedAt: text(row.received_at),
  }));
}

export async function markMessageApproved(id: string, approvedBy: string): Promise<void> {
  const sql = await getSql();
  await sql.query("update messages set approved_by = $2 where id = $1", [id, approvedBy]);
}

export async function clearMessageApproval(id: string): Promise<void> {
  const sql = await getSql();
  await sql.query("update messages set approved_by = null where id = $1", [id]);
}

export async function paidInvoiceCountForContact(contactId: string): Promise<number> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    `select count(*)::int as n
     from invoices i
     join jobs j on j.id = i.job_id
     join quotes q on q.id = j.quote_id
     join enquiries e on e.id = q.enquiry_id
     where e.contact_id = $1 and i.status = 'paid'`,
    [contactId],
  );
  return integer(row?.n);
}

export async function enquiryForInvoice(invoiceId: string): Promise<Enquiry | null> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    `select e.* from invoices i
     join jobs j on j.id = i.job_id
     join quotes q on q.id = j.quote_id
     join enquiries e on e.id = q.enquiry_id
     where i.id = $1`,
    [invoiceId],
  );
  return row ? enquiryFrom(row) : null;
}

export async function enquiryForQuote(quoteId: string): Promise<Enquiry | null> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    `select e.* from quotes q join enquiries e on e.id = q.enquiry_id where q.id = $1`,
    [quoteId],
  );
  return row ? enquiryFrom(row) : null;
}

export async function enquiryByDocumentNumber(reference: string): Promise<Enquiry | null> {
  const sql = await getSql();
  const value = reference.trim().toUpperCase();
  if (/^VA-Q-\d{4}$/.test(value)) {
    const row = await sql.one<Row>(
      "select e.* from quotes q join enquiries e on e.id = q.enquiry_id where upper(q.number) = $1",
      [value],
    );
    return row ? enquiryFrom(row) : null;
  }
  if (/^VA-\d{4}$/.test(value)) {
    const row = await sql.one<Row>(
      `select e.* from invoices i
       join jobs j on j.id = i.job_id
       join quotes q on q.id = j.quote_id
       join enquiries e on e.id = q.enquiry_id
       where upper(i.number) = $1 or upper(i.reference) = $1`,
      [value],
    );
    return row ? enquiryFrom(row) : null;
  }
  return null;
}

export async function listSubscriptionsDue(): Promise<
  { id: string; companyName: string; contactId: string | null; planId: string; priceCents: number; nextReportDate: string | null }[]
> {
  const sql = await getSql();
  const rows = await sql.query<Row>(
    `select id, company_name, contact_id, plan_id, price_cents, next_report_date
     from subscriptions
     where status = 'active' and (next_report_date is null or next_report_date <= current_date)
     order by next_report_date asc nulls first limit 50`,
    [],
  );
  return rows.map((row) => ({
    id: text(row.id),
    companyName: text(row.company_name),
    contactId: nullableText(row.contact_id),
    planId: text(row.plan_id),
    priceCents: integer(row.price_cents),
    nextReportDate: nullableText(row.next_report_date),
  }));
}

export async function advanceSubscriptionReport(id: string): Promise<void> {
  const sql = await getSql();
  await sql.query(
    `update subscriptions set next_report_date = (current_date + interval '1 month')::date,
       updated_at = now() where id = $1`,
    [id],
  );
}

/* -------------------------------------------------------------------- policy */

export async function readPolicy(): Promise<Record<string, string>> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select key, value from policy order by key asc");
  return Object.fromEntries(rows.map((row) => [text(row.key), text(row.value)]));
}

export async function writePolicy(key: string, value: string, note = ""): Promise<void> {
  const sql = await getSql();
  await sql.query(
    `insert into policy (key, value, note, updated_at) values ($1, $2, $3, now())
     on conflict (key) do update set value = excluded.value, note = excluded.note, updated_at = now()`,
    [key, value, note],
  );
}

/* ---------------------------------------------------------------- action log */

export async function logAction(input: {
  agent: string;
  action: string;
  target?: string;
  inputHash?: string;
  result?: string;
  governorDecision: "allow" | "deny" | "hold";
}): Promise<void> {
  const sql = await getSql();
  await sql.query(
    `insert into action_log (id, agent, action, target, input_hash, result, governor_decision)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      randomUUID(),
      input.agent,
      input.action,
      input.target ?? "",
      input.inputHash ?? "",
      input.result ?? "",
      input.governorDecision,
    ],
  );
}

export async function listActionLog(limit = 200): Promise<
  { id: string; agent: string; action: string; target: string; result: string; governorDecision: string; createdAt: string }[]
> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from action_log order by created_at desc limit $1", [limit]);
  return rows.map((row) => ({
    id: text(row.id),
    agent: text(row.agent),
    action: text(row.action),
    target: text(row.target),
    result: text(row.result),
    governorDecision: text(row.governor_decision),
    createdAt: text(row.created_at),
  }));
}

export async function countActionsToday(agent?: string): Promise<number> {
  const sql = await getSql();
  const row = agent
    ? await sql.one<Row>(
        `select count(*)::int as n from action_log
         where governor_decision = 'allow' and agent = $1 and created_at >= date_trunc('day', now())`,
        [agent],
      )
    : await sql.one<Row>(
        `select count(*)::int as n from action_log
         where governor_decision = 'allow' and created_at >= date_trunc('day', now())`,
        [],
      );
  return integer(row?.n);
}

/* ----------------------------------------------------------------- agent runs */

export async function recordAgentRun(input: {
  agent: string;
  duty: string;
  status: string;
  modelUsed?: string | null;
  tokensUsed?: number;
  latencyMs?: number;
  itemsProcessed?: number;
  errors?: string;
  startedAt: string;
}): Promise<void> {
  const sql = await getSql();
  await sql.query(
    `insert into agent_runs (id, agent_id, duty, status, model_used, tokens_used, latency_ms,
       items_processed, errors, started_at, finished_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())`,
    [
      randomUUID(),
      input.agent,
      input.duty,
      input.status,
      input.modelUsed ?? null,
      Math.max(0, Math.round(input.tokensUsed ?? 0)),
      Math.max(0, Math.round(input.latencyMs ?? 0)),
      Math.max(0, Math.round(input.itemsProcessed ?? 0)),
      input.errors ?? "",
      input.startedAt,
    ],
  );
}

export async function countAgentRunsToday(agent: string): Promise<number> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    `select count(*)::int as n from agent_runs
     where agent_id = $1 and started_at >= date_trunc('day', now())`,
    [agent],
  );
  return integer(row?.n);
}

export async function listAgentRuns(limit = 100): Promise<AgentRunRecord[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from agent_runs order by started_at desc limit $1", [limit]);
  return rows.map((row) => ({
    id: text(row.id),
    agent: text(row.agent_id),
    duty: text(row.duty),
    status: text(row.status),
    modelUsed: nullableText(row.model_used),
    tokensUsed: integer(row.tokens_used),
    latencyMs: integer(row.latency_ms),
    itemsProcessed: integer(row.items_processed),
    errors: text(row.errors),
    startedAt: text(row.started_at),
    finishedAt: nullableText(row.finished_at),
  }));
}

/* ------------------------------------------------------------------- reports */

export async function createReport(input: {
  type: "daily" | "weekly" | "monthly";
  body: string;
}): Promise<Report> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query("insert into reports (id, type, body) values ($1, $2, $3)", [
    id,
    input.type,
    input.body,
  ]);
  const row = await sql.one<Row>("select * from reports where id = $1", [id]);
  return {
    id: text((row as Row).id),
    type: text((row as Row).type) as Report["type"],
    body: text((row as Row).body),
    sentAt: nullableText((row as Row).sent_at),
    createdAt: text((row as Row).created_at),
  };
}

export async function listReports(limit = 60): Promise<Report[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from reports order by created_at desc limit $1", [limit]);
  return rows.map((row) => ({
    id: text(row.id),
    type: text(row.type) as Report["type"],
    body: text(row.body),
    sentAt: nullableText(row.sent_at),
    createdAt: text(row.created_at),
  }));
}

export async function latestReport(type: Report["type"]): Promise<Report | null> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    "select * from reports where type = $1 order by created_at desc limit 1",
    [type],
  );
  if (!row) return null;
  return {
    id: text(row.id),
    type: text(row.type) as Report["type"],
    body: text(row.body),
    sentAt: nullableText(row.sent_at),
    createdAt: text(row.created_at),
  };
}

/* ----------------------------------------------------------------- knowledge */

export async function createKnowledgeItem(input: {
  sourceJob: string;
  title: string;
  problem: string;
  solution: string;
  tags: string;
}): Promise<KnowledgeItem> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query(
    `insert into knowledge_items (id, source_job, title, problem, solution, tags)
     values ($1, $2, $3, $4, $5, $6)`,
    [id, input.sourceJob, input.title, input.problem, input.solution, input.tags],
  );
  return { id, createdAt: new Date().toISOString(), ...input };
}

export async function listKnowledge(limit = 200): Promise<KnowledgeItem[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from knowledge_items order by created_at desc limit $1", [
    limit,
  ]);
  return rows.map((row) => ({
    id: text(row.id),
    sourceJob: text(row.source_job),
    title: text(row.title),
    problem: text(row.problem),
    solution: text(row.solution),
    tags: text(row.tags),
    createdAt: text(row.created_at),
  }));
}

export async function knowledgeForJob(jobId: string): Promise<KnowledgeItem | null> {
  const sql = await getSql();
  const row = await sql.one<Row>("select * from knowledge_items where source_job = $1 limit 1", [
    jobId,
  ]);
  if (!row) return null;
  return {
    id: text(row.id),
    sourceJob: text(row.source_job),
    title: text(row.title),
    problem: text(row.problem),
    solution: text(row.solution),
    tags: text(row.tags),
    createdAt: text(row.created_at),
  };
}

/* --------------------------------------------------------------- tool results */

export async function recordToolResult(input: {
  toolName: string;
  input: string;
  output: string;
  enquiryId?: string | null;
}): Promise<ToolResult> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query(
    `insert into tool_results (id, tool_name, input, output, enquiry_id) values ($1, $2, $3, $4, $5)`,
    [id, input.toolName, input.input, input.output, input.enquiryId ?? null],
  );
  return {
    id,
    toolName: input.toolName,
    input: input.input,
    output: input.output,
    enquiryId: input.enquiryId ?? null,
    createdAt: new Date().toISOString(),
  };
}

export async function listToolResults(limit = 100): Promise<ToolResult[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>("select * from tool_results order by created_at desc limit $1", [
    limit,
  ]);
  return rows.map((row) => ({
    id: text(row.id),
    toolName: text(row.tool_name),
    input: text(row.input),
    output: text(row.output),
    enquiryId: nullableText(row.enquiry_id),
    createdAt: text(row.created_at),
  }));
}

/* -------------------------------------------------------------------- events */

export async function insertEvent(input: {
  type: string;
  entity: string;
  entityId: string;
}): Promise<DeskEvent> {
  const sql = await getSql();
  const id = randomUUID();
  await sql.query("insert into desk_events (id, type, entity, entity_id) values ($1, $2, $3, $4)", [
    id,
    input.type,
    input.entity,
    input.entityId,
  ]);
  return {
    id,
    type: input.type,
    entity: input.entity,
    entityId: input.entityId,
    createdAt: new Date().toISOString(),
    processedAt: null,
    attempts: 0,
    lastError: "",
  };
}

export async function pendingEvents(limit = 50): Promise<DeskEvent[]> {
  const sql = await getSql();
  const rows = await sql.query<Row>(
    "select * from desk_events where processed_at is null order by created_at asc limit $1",
    [limit],
  );
  return rows.map((row) => ({
    id: text(row.id),
    type: text(row.type),
    entity: text(row.entity),
    entityId: text(row.entity_id),
    createdAt: text(row.created_at),
    processedAt: nullableText(row.processed_at),
    attempts: integer(row.attempts),
    lastError: text(row.last_error),
  }));
}

export async function markEvent(id: string, error?: string): Promise<void> {
  const sql = await getSql();
  if (error) {
    await sql.query(
      "update desk_events set attempts = attempts + 1, last_error = $2 where id = $1",
      [id, error.slice(0, 500)],
    );
    return;
  }
  await sql.query("update desk_events set processed_at = now(), last_error = '' where id = $1", [id]);
}

/* ------------------------------------------------------------------ overview */

export async function deskCounts(): Promise<{
  contacts: number;
  enquiries: number;
  messages: number;
  quotes: number;
  jobs: number;
  invoices: number;
  deposits: number;
  knowledge: number;
  toolResults: number;
}> {
  const sql = await getSql();
  const row = await sql.one<Row>(
    `select
       (select count(*)::int from contacts) as contacts,
       (select count(*)::int from enquiries) as enquiries,
       (select count(*)::int from messages) as messages,
       (select count(*)::int from quotes) as quotes,
       (select count(*)::int from jobs) as jobs,
       (select count(*)::int from invoices) as invoices,
       (select count(*)::int from deposits) as deposits,
       (select count(*)::int from knowledge_items) as knowledge,
       (select count(*)::int from tool_results) as tool_results`,
    [],
  );
  return {
    contacts: integer(row?.contacts),
    enquiries: integer(row?.enquiries),
    messages: integer(row?.messages),
    quotes: integer(row?.quotes),
    jobs: integer(row?.jobs),
    invoices: integer(row?.invoices),
    deposits: integer(row?.deposits),
    knowledge: integer(row?.knowledge),
    toolResults: integer(row?.tool_results),
  };
}
