/**
 * money.ts — every number in the desk lives here.
 *
 * Models may draft wording. They never compute a price, a VAT figure, an
 * invoice total or a deposit match; those are arithmetic and are decided by
 * this file alone.
 */

import type { InvoiceLine, RateCard } from "./types.ts";

export const VAT_RATE = 0.15;

export function toCents(zar: number | string | null | undefined): number {
  if (zar === null || zar === undefined || zar === "") return 0;
  const value = typeof zar === "string" ? Number(zar) : zar;
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100);
}

export function toZar(cents: number): number {
  return Math.round(cents) / 100;
}

const zarFormat = new Intl.NumberFormat("en-ZA", {
  style: "currency",
  currency: "ZAR",
  minimumFractionDigits: 2,
});

export function formatZar(cents: number): string {
  return zarFormat.format(cents / 100);
}

export type QuoteFigure = {
  rateCents: number;
  hours: number;
  netCents: number;
  vatCents: number;
  totalCents: number;
};

/**
 * Price a quote from a published rate and recorded hours. VAT is only added
 * when the written quote says so; every published line defaults to VAT
 * excluded.
 */
export function quoteFigure(input: {
  rate: RateCard;
  hours: number;
  vat: boolean;
}): QuoteFigure {
  if (input.rate.priceZar === null) {
    throw new Error(`${input.rate.serviceLine} is priced only in a scoped written quote.`);
  }
  if (!Number.isFinite(input.hours) || input.hours <= 0) {
    throw new Error("Quote hours must be a positive number.");
  }
  const rateCents = toCents(input.rate.priceZar);
  const netCents = Math.round(rateCents * input.hours);
  const vatCents = input.vat ? Math.round(netCents * VAT_RATE) : 0;
  return {
    rateCents,
    hours: input.hours,
    netCents,
    vatCents,
    totalCents: netCents + vatCents,
  };
}

export function invoiceFigure(lines: InvoiceLine[]): {
  netCents: number;
  vatCents: number;
  totalCents: number;
} {
  const netCents = lines.reduce((sum, line) => sum + Math.round(line.amountCents), 0);
  return { netCents, vatCents: 0, totalCents: netCents };
}

export function quoteNumber(sequence: number): string {
  return `VA-Q-${String(sequence).padStart(4, "0")}`;
}

export function invoiceNumber(sequence: number): string {
  return `VA-${String(sequence).padStart(4, "0")}`;
}

export function addDays(iso: string, days: number): string {
  const date = new Date(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}

export function dateOnly(iso: string): string {
  return iso.slice(0, 10);
}

export function normaliseReference(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

/** A typo, a missing "VA-", or a truncated reference — never a guess at an amount. */
export function fuzzyReference(depositReference: string, invoiceReference: string): boolean {
  const a = normaliseReference(depositReference);
  const b = normaliseReference(invoiceReference);
  if (!a || !b) return false;
  if (a === b) return true;
  const strip = (value: string) => value.replace(/^VA/, "");
  if (strip(a) === strip(b)) return true;
  const distance = levenshtein(a, b);
  const allowed = Math.max(1, Math.min(2, Math.floor(b.length / 3)));
  return distance <= allowed;
}

export type InvoiceForMatch = {
  id: string;
  number: string;
  reference: string;
  totalCents: number;
  status: string;
};

export type PriorDeposit = {
  amountCents: number;
  reference: string;
  receivedAt: string;
};

export type MatchOutcome =
  | {
      status: "matched";
      method: "exact";
      invoiceId: string;
      invoiceNumber: string;
      reason: string;
    }
  | {
      status: "ambiguous";
      method: "fuzzy" | "duplicate";
      invoiceId: string | null;
      invoiceNumber: string | null;
      reason: string;
    }
  | {
      status: "unmatched";
      method: "amount_only" | "none";
      invoiceId: null;
      invoiceNumber: null;
      reason: string;
    };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Three-way deposit matching, in the order the business runs it:
 *   1. exact reference + exact amount            -> matched
 *   2. exact amount + fuzzy reference            -> ambiguous (owner approves)
 *   3. amount only, no usable reference          -> unmatched (ask the payer)
 *   4. same amount + reference within 24 hours   -> ambiguous (never double-pay)
 */
export function matchDeposit(
  deposit: { amountCents: number; reference: string; receivedAt: string },
  invoices: InvoiceForMatch[],
  priorDeposits: PriorDeposit[] = [],
): MatchOutcome {
  const reference = normaliseReference(deposit.reference);
  const receivedAt = new Date(deposit.receivedAt).getTime();

  const duplicate = priorDeposits.find((prior) => {
    if (toCents(prior.amountCents) !== toCents(deposit.amountCents)) return false;
    if (normaliseReference(prior.reference) !== reference) return false;
    const gap = Math.abs(new Date(prior.receivedAt).getTime() - receivedAt);
    return Number.isFinite(gap) && gap <= DAY_MS;
  });
  if (duplicate) {
    return {
      status: "ambiguous",
      method: "duplicate",
      invoiceId: null,
      invoiceNumber: null,
      reason: `The same amount and reference already arrived within 24 hours. Held for the owner; no invoice is marked paid twice.`,
    };
  }

  const open = invoices.filter((invoice) => invoice.status !== "paid");

  const exact = open.find(
    (invoice) =>
      normaliseReference(invoice.reference) === reference &&
      toCents(invoice.totalCents) === toCents(deposit.amountCents),
  );
  if (exact) {
    return {
      status: "matched",
      method: "exact",
      invoiceId: exact.id,
      invoiceNumber: exact.number,
      reason: `Exact reference ${exact.reference} and exact amount ${formatZar(toCents(deposit.amountCents))}.`,
    };
  }

  const byAmount = open.filter(
    (invoice) => toCents(invoice.totalCents) === toCents(deposit.amountCents),
  );

  if (reference && byAmount.length) {
    const fuzzy = byAmount.find((invoice) => fuzzyReference(deposit.reference, invoice.reference));
    if (fuzzy) {
      return {
        status: "ambiguous",
        method: "fuzzy",
        invoiceId: fuzzy.id,
        invoiceNumber: fuzzy.number,
        reason: `Amount matches ${fuzzy.number} and the reference is a near match ("${deposit.reference}" against "${fuzzy.reference}"). Held for one-tap owner approval.`,
      };
    }
  }

  if (!reference) {
    return {
      status: "unmatched",
      method: "amount_only",
      invoiceId: null,
      invoiceNumber: null,
      reason: `Received ${formatZar(toCents(deposit.amountCents))} with no usable reference. The payer is asked to confirm their VA-#### reference.`,
    };
  }

  if (byAmount.length > 1) {
    return {
      status: "ambiguous",
      method: "fuzzy",
      invoiceId: null,
      invoiceNumber: null,
      reason: `The amount matches ${byAmount.length} open invoices and the reference does not single one out.`,
    };
  }

  return {
    status: "unmatched",
    method: "none",
    invoiceId: null,
    invoiceNumber: null,
    reason: `Reference "${deposit.reference}" does not match an open invoice for ${formatZar(toCents(deposit.amountCents))}.`,
  };
}

export type OverdueStage = {
  stage: 0 | 1 | 2 | 3 | 4;
  daysOverdue: number;
  action: "none" | "reminder_1" | "reminder_2_pause" | "reminder_3_flag" | "auto_hold";
  label: string;
};

/** Due date, +7, +14, +21 — the ladder from Section 6, computed in code. */
export function overdueStage(dueDate: string, now: Date = new Date()): OverdueStage {
  const due = new Date(`${dueDate.slice(0, 10)}T00:00:00Z`).getTime();
  const daysOverdue = Math.floor((now.getTime() - due) / DAY_MS);
  if (!Number.isFinite(daysOverdue) || daysOverdue < 0) {
    return { stage: 0, daysOverdue: 0, action: "none", label: "Not due" };
  }
  if (daysOverdue < 7) {
    return { stage: 1, daysOverdue, action: "reminder_1", label: "Reminder 1" };
  }
  if (daysOverdue < 14) {
    return {
      stage: 2,
      daysOverdue,
      action: "reminder_2_pause",
      label: "Reminder 2 · new work paused",
    };
  }
  if (daysOverdue < 21) {
    return { stage: 3, daysOverdue, action: "reminder_3_flag", label: "Reminder 3 · owner flagged" };
  }
  return { stage: 4, daysOverdue, action: "auto_hold", label: "Auto-hold · owner decision" };
}

/** What the desk expects to have arrived, from real open invoices only. */
export function expectedDeposits(invoices: InvoiceForMatch[]): InvoiceForMatch[] {
  return invoices.filter((invoice) => invoice.status !== "paid");
}
