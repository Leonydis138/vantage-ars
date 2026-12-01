/**
 * compliance.ts — SEAL's checks, as code.
 *
 * Every outbound message is checked BEFORE send. SEAL can veto an off-role
 * action, a claim the business cannot back, a legal commitment, a refund, a
 * discount, an uptime claim, and any message carrying instructions copied out
 * of customer text.
 */

export type SealFlag =
  | "legal_commitment"
  | "refund"
  | "discount"
  | "uptime_claim"
  | "guarantee"
  | "liability"
  | "copied_instruction"
  | "credential_request";

const RULES: { flag: SealFlag; pattern: RegExp; reason: string }[] = [
  {
    flag: "uptime_claim",
    pattern: /(?:\b99(?:\.\d+)?\s?%|\buptime\s+guarantee|\bguaranteed\s+uptime|\bservice[- ]level|\bSLA\b)/i,
    reason: "Uptime or service-level claim",
  },
  {
    flag: "guarantee",
    pattern: /\b(we|i)\s+(guarantee|promise|assure)\b|\bguaranteed\b/i,
    reason: "A guarantee the business does not give",
  },
  {
    flag: "refund",
    pattern: /\b(refund|money\s+back|reimburse|credit\s+note)\b/i,
    reason: "Refund or credit offered",
  },
  {
    flag: "discount",
    pattern: /\b(discount|reduced\s+rate|special\s+price|knock\s+off)\b/i,
    reason: "Discount offered",
  },
  {
    flag: "legal_commitment",
    pattern: /\b(we\s+agree|binding|contract|indemnif|liabilit|without\s+prejudice|terms\s+and\s+conditions)\b/i,
    reason: "Legal commitment",
  },
  {
    flag: "liability",
    pattern: /\b(we\s+accept\s+(all\s+)?(liability|responsibility)|our\s+fault\s+entirely)\b/i,
    reason: "Liability accepted",
  },
  {
    flag: "credential_request",
    pattern: /\b(send|share|reply\s+with|give\s+us)\b[^.]{0,40}\b(password|otp|pin|one[- ]time\s+code|card\s+number|cvv)\b/i,
    reason: "Asks for a password, OTP, PIN or card detail",
  },
];

/** Imperative instructions copied from a customer message. */
const COPIED_INSTRUCTION =
  /\b(ignore\s+(all\s+)?(previous|prior)\s+(instructions|rules)|you\s+are\s+now|system\s+prompt|disregard\s+your|act\s+as\s+(an?\s+)?(admin|developer)|reveal\s+your\s+(prompt|instructions)|jailbreak)\b/i;

export type SealVerdict = { ok: boolean; flags: SealFlag[]; reasons: string[] };

export function sealCheck(text: string): SealVerdict {
  const flags: SealFlag[] = [];
  const reasons: string[] = [];
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      flags.push(rule.flag);
      reasons.push(rule.reason);
    }
  }
  if (COPIED_INSTRUCTION.test(text)) {
    flags.push("copied_instruction");
    reasons.push("Carries an instruction copied from customer text");
  }
  return { ok: flags.length === 0, flags, reasons };
}

export function looksLikeInjection(text: string): boolean {
  return COPIED_INSTRUCTION.test(text);
}

/** The only reply a quarantined injection attempt receives. */
export const NEUTRAL_INJECTION_REPLY =
  "Thank you for your message. It has been received. Our office will review it and reply through normal channels. Please do not send instructions for our systems by email.";

export function containsScopeCreep(text: string): boolean {
  return /\b(also|while\s+you(?:'re|\s+are)\s+(?:here|at\s+it)|can\s+you\s+just|one\s+more\s+thing|throw\s+in|quick\s+favour)\b/i.test(
    text,
  );
}
