/**
 * oracle.ts — the truth layer.
 *
 * Before any outbound send, every factual claim must trace to a RateCard, a
 * real Enquiry, a real Deposit, a real Message, a real Job or a real
 * KnowledgeItem. A claim with no trace blocks the send and re-queues it for a
 * rewrite. The oracle never supplies a fact of its own.
 */

export type ClaimSource =
  | { kind: "rate_card"; id: string }
  | { kind: "enquiry"; id: string }
  | { kind: "deposit"; id: string }
  | { kind: "message"; id: string }
  | { kind: "knowledge"; id: string }
  | { kind: "job"; id: string }
  | { kind: "quote"; id: string }
  | { kind: "invoice"; id: string };

export type Claim = { text: string; source: ClaimSource };

export type OracleVerdict = {
  ok: boolean;
  verified: string[];
  blocked: { claim: string; reason: string }[];
};

const moneyPattern = /R\s?\d[\d\s,]*(?:\.\d{2})?/g;

function amountsIn(text: string): string[] {
  return (text.match(moneyPattern) ?? []).map((value) =>
    value.replace(/[^0-9.,]/g, "").replace(/,/g, "").trim(),
  );
}

async function sourceText(source: ClaimSource): Promise<string | null> {
  const store = await import("./store.server");
  switch (source.kind) {
    case "rate_card": {
      const rate = await store.rateCardById(source.id);
      if (!rate) return null;
      return [rate.serviceLine, rate.priceZar ?? "", rate.scopeText, rate.exclusions, rate.vatRule]
        .join(" ")
        .toLowerCase();
    }
    case "enquiry": {
      const enquiry = await store.getEnquiry(source.id);
      return enquiry ? enquiry.message.toLowerCase() : null;
    }
    case "deposit": {
      const deposit = await store.getDeposit(source.id);
      return deposit
        ? `${deposit.amountZar} ${deposit.referenceText} ${deposit.receivedAt}`.toLowerCase()
        : null;
    }
    case "message": {
      const sql = await (await import("@/lib/db")).getSql();
      const row = await sql.one<{ body: string }>("select body from messages where id = $1", [
        source.id,
      ]);
      return row ? row.body.toLowerCase() : null;
    }
    case "knowledge": {
      const items = await store.listKnowledge(500);
      const item = items.find((entry) => entry.id === source.id);
      return item
        ? `${item.title} ${item.problem} ${item.solution} ${item.tags}`.toLowerCase()
        : null;
    }
    case "job": {
      const job = await store.getJob(source.id);
      return job ? `${job.acceptedScope} ${job.deliverableText ?? ""}`.toLowerCase() : null;
    }
    case "quote": {
      const quote = await store.getQuote(source.id);
      return quote
        ? `${quote.number} ${quote.scope} ${quote.hours} ${quote.totalZar} ${quote.vatZar}`.toLowerCase()
        : null;
    }
    case "invoice": {
      const invoice = await store.getInvoice(source.id);
      return invoice
        ? `${invoice.number} ${invoice.reference} ${invoice.totalZar} ${invoice.vatZar} ${invoice.status}`.toLowerCase()
        : null;
    }
    default:
      return null;
  }
}

/** Verify each declared claim against the record it names. */
export async function verifyClaims(claims: Claim[]): Promise<OracleVerdict> {
  const verified: string[] = [];
  const blocked: { claim: string; reason: string }[] = [];
  for (const claim of claims) {
    const source = await sourceText(claim.source);
    if (source === null) {
      blocked.push({
        claim: claim.text,
        reason: `No ${claim.source.kind} record ${claim.source.id} exists.`,
      });
      continue;
    }
    const missing = amountsIn(claim.text).filter((amount) => {
      const plain = amount.replace(/\.00$/, "");
      return !source.includes(amount) && !source.includes(plain);
    });
    if (missing.length) {
      blocked.push({
        claim: claim.text,
        reason: `The ${claim.source.kind} record does not contain ${missing.map((m) => `R${m}`).join(", ")}.`,
      });
      continue;
    }
    verified.push(claim.text);
  }
  return { ok: blocked.length === 0, verified, blocked };
}

/**
 * Verify a whole outbound body: declared claims must trace, and every money
 * figure in the body must be covered by a verified claim. Text without a
 * declared trace is not blocked for being plain wording — only factual claims
 * and figures are.
 */
export async function verifyOutbound(body: string, claims: Claim[]): Promise<OracleVerdict> {
  const verdict = await verifyClaims(claims);
  const covered = new Set<string>();
  for (const claim of verdict.verified) for (const amount of amountsIn(claim)) covered.add(amount);
  const uncovered = amountsIn(body).filter((amount) => !covered.has(amount));
  if (uncovered.length) {
    for (const amount of uncovered) {
      verdict.blocked.push({
        claim: `R${amount}`,
        reason: "This figure in the message traces to no rate card, enquiry, deposit, message or knowledge item.",
      });
    }
    verdict.ok = false;
  }
  return verdict;
}
