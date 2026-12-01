/**
 * Vantage-ARS v2 — the desk domain types.
 *
 * These mirror the records in migrations/0018_desk_v2.sql. Amounts are always
 * integer cents inside the application; the database stores ZAR decimals for
 * readability and money.ts is the only place that converts between them.
 */

export type Channel = "form" | "chat" | "email" | "voicemail" | "payment" | "tool";

export type EnquiryStatus =
  | "new"
  | "qualified"
  | "handed_off"
  | "quoted"
  | "accepted"
  | "in_progress"
  | "delivered"
  | "invoiced"
  | "paid"
  | "closed"
  | "rejected";

export type QuoteStatus = "draft" | "sent" | "accepted" | "expired" | "declined";
export type JobStatus = "accepted" | "in_progress" | "delivered" | "closed";
export type InvoiceStatus = "sent" | "part_paid" | "paid" | "overdue";
export type MatchStatus = "matched" | "unmatched" | "ambiguous";
export type MatchMethod = "exact" | "fuzzy" | "amount_only" | "duplicate" | "manual" | "none";
export type GovernorDecision = "allow" | "deny" | "hold";

export type Contact = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  company: string | null;
  source: Channel;
  consentToContact: boolean;
  trustScore: number;
  workPaused: boolean;
  createdAt: string;
};

export type Enquiry = {
  id: string;
  contactId: string;
  serviceLine: string | null;
  startedWhen: string;
  message: string;
  channel: Channel;
  status: EnquiryStatus;
  score: number;
  urgency: "low" | "normal" | "high" | "critical";
  technicalComplexity: "low" | "medium" | "high" | "unknown";
  riskScore: number;
  nextBestAction: string | null;
  confidence: number;
  flags: string[];
  createdAt: string;
};

export type Message = {
  id: string;
  enquiryId: string;
  direction: "in" | "out";
  channel: Channel;
  subject: string;
  body: string;
  headers: string;
  receivedAt: string;
  agent: string | null;
  approvedBy: string | null;
};

export type RateCard = {
  id: string;
  serviceLine: string;
  unit: string;
  priceZar: number | null;
  scopeText: string;
  exclusions: string;
  vatRule: string;
  active: boolean;
};

export type Quote = {
  id: string;
  enquiryId: string;
  number: string;
  rateCardId: string | null;
  scope: string;
  hours: number;
  totalZar: number;
  vatZar: number;
  validUntil: string | null;
  status: QuoteStatus;
  acceptedAt: string | null;
  acceptanceMessage: string | null;
  createdAt: string;
};

export type Job = {
  id: string;
  quoteId: string;
  status: JobStatus;
  acceptedScope: string;
  deliverableText: string | null;
  deliverableHash: string | null;
  deliverableVersion: number;
  hoursLogged: number;
  completedAt: string | null;
  createdAt: string;
};

export type Invoice = {
  id: string;
  jobId: string;
  number: string;
  lines: InvoiceLine[];
  totalZar: number;
  vatZar: number;
  dueDate: string;
  status: InvoiceStatus;
  reference: string;
  createdAt: string;
};

export type InvoiceLine = {
  description: string;
  quantity: number;
  unitCents: number;
  amountCents: number;
};

export type Deposit = {
  id: string;
  sourceMessage: string | null;
  amountZar: number;
  referenceText: string;
  receivedAt: string;
  matchedInvoice: string | null;
  matchStatus: MatchStatus;
  matchMethod: MatchMethod;
  raw: string;
  createdAt: string;
};

export type Report = {
  id: string;
  type: "daily" | "weekly" | "monthly";
  body: string;
  sentAt: string | null;
  createdAt: string;
};

export type KnowledgeItem = {
  id: string;
  sourceJob: string;
  title: string;
  problem: string;
  solution: string;
  tags: string;
  createdAt: string;
};

export type ToolResult = {
  id: string;
  toolName: string;
  input: string;
  output: string;
  enquiryId: string | null;
  createdAt: string;
};

export type AgentRunRecord = {
  id: string;
  agent: string;
  duty: string;
  status: string;
  modelUsed: string | null;
  tokensUsed: number;
  latencyMs: number;
  itemsProcessed: number;
  errors: string;
  startedAt: string;
  finishedAt: string | null;
};

export type DeskEvent = {
  id: string;
  type: string;
  entity: string;
  entityId: string;
  createdAt: string;
  processedAt: string | null;
  attempts: number;
  lastError: string;
};
