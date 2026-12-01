/**
 * governor.ts — every agent action asks the governor BEFORE acting.
 *
 * It reads Policy, checks the action against the agent's role and the standing
 * limits, checks the kill switch, and answers allow, deny or hold-for-owner.
 * Every decision is appended to ActionLog. There is no payment-out action and
 * no banking action an agent could ever be granted.
 */

import type { GovernorDecision } from "./types.ts";

export const POLICY_DEFAULTS: Record<string, string> = {
  KILL_SWITCH_OUTBOUND: "false",
  HOLD_OVER_ZAR: "5000",
  DAILY_ACTION_CAP: "20",
  OUTBOUND_PER_ENQUIRY_DAY: "3",
  TRUSTED_QUOTE_AUTO_APPROVE_ZAR: "5000",
  BANK_FEED: "none",
};

export type ActionKind =
  | "classify"
  | "acknowledge"
  | "neutral_acknowledge"
  | "route_inbound"
  | "open_enquiry"
  | "score_lead"
  | "marketing_followup"
  | "quote_draft"
  | "quote_send"
  | "deliverable_write"
  | "invoice"
  | "receipt"
  | "chase"
  | "match_deposit"
  | "record_deposit"
  | "report"
  | "knowledge"
  | "retention"
  | "notify_owner"
  | "credential_check"
  | "audit"
  | "verify"
  | "propose_policy"
  | "subscription_end"
  | "cost"
  | "payment_out"
  | "banking_change";

export const AGENT_ROLES: Record<string, ActionKind[]> = {
  foyer: ["classify", "acknowledge", "neutral_acknowledge", "route_inbound", "open_enquiry", "notify_owner"],
  signal: ["score_lead", "marketing_followup", "notify_owner"],
  close: ["quote_draft", "quote_send", "notify_owner"],
  desk: ["acknowledge", "route_inbound", "notify_owner"],
  forge: ["deliverable_write", "quote_draft", "notify_owner"],
  ledger: ["invoice", "receipt", "chase", "match_deposit", "record_deposit", "report", "notify_owner"],
  keep: ["report", "knowledge", "retention", "notify_owner"],
  vantage: ["route_inbound", "report", "notify_owner", "classify"],
  seal: ["audit", "notify_owner"],
  key: ["credential_check", "notify_owner"],
  oracle: ["verify", "notify_owner"],
  mirror: ["audit", "notify_owner"],
  evolve: ["propose_policy", "notify_owner"],
};

/** Outbound to a customer. The kill switch stops all of these. */
const OUTBOUND: ActionKind[] = [
  "acknowledge",
  "quote_send",
  "receipt",
  "chase",
  "marketing_followup",
];

/** No agent role exists for these, at any limit, ever. */
const NEVER: ActionKind[] = ["payment_out", "banking_change", "cost"];

export type GovernorInput = {
  agent: string;
  action: ActionKind;
  target?: string;
  amountCents?: number;
  enquiryId?: string | null;
  contactWroteIn?: boolean;
  paidInvoiceCount?: number;
  priceOnRateCard?: boolean;
  withinAcceptedScope?: boolean;
  outboundTodayForEnquiry?: number;
  actionsToday?: number;
  enquiryFlags?: string[];
  complianceFlags?: string[];
};

export type GovernorResult = {
  decision: GovernorDecision;
  rule: string;
  reason: string;
};

function policyNumber(policy: Record<string, string>, key: string, fallback: number): number {
  const raw = policy[key];
  const value = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function decideGovernor(
  input: GovernorInput,
  policy: Record<string, string> = POLICY_DEFAULTS,
): GovernorResult {
  const role = AGENT_ROLES[input.agent];
  if (!role) return { decision: "deny", rule: "role", reason: `No role exists for ${input.agent}.` };

  if (NEVER.includes(input.action)) {
    return {
      decision: "deny",
      rule: "bank_safe",
      reason: "Agents never pay out, move money, or change banking. Only the owner's own standing order moves money.",
    };
  }

  if (input.action === "payment_out" || input.action === "banking_change") {
    return {
      decision: "deny",
      rule: "bank_safe",
      reason: "No agent role exists for payments or banking changes.",
    };
  }

  if (!role.includes(input.action)) {
    return {
      decision: "deny",
      rule: "role",
      reason: `${input.agent.toUpperCase()} may not ${input.action.replaceAll("_", " ")}.`,
    };
  }

  const flags = input.enquiryFlags ?? [];
  if (flags.includes("injection") && input.action !== "neutral_acknowledge" && input.action !== "audit" && input.action !== "notify_owner") {
    return {
      decision: "deny",
      rule: "injection",
      reason: "The enquiry is flagged as an injection attempt. It is quarantined; only the fixed neutral reply is allowed.",
    };
  }

  const killSwitch = (policy.KILL_SWITCH_OUTBOUND ?? "false").toLowerCase() === "true";
  if (killSwitch && OUTBOUND.includes(input.action)) {
    return {
      decision: "deny",
      rule: "kill_switch",
      reason: "The outbound kill switch is on. No customer mail leaves the desk.",
    };
  }

  if (OUTBOUND.includes(input.action) && input.contactWroteIn === false) {
    return {
      decision: "deny",
      rule: "no_cold_outreach",
      reason: "This contact never wrote in. The desk does not cold-outreach.",
    };
  }

  const amountCents = Math.max(0, input.amountCents ?? 0);
  const holdCents = Math.round(policyNumber(policy, "HOLD_OVER_ZAR", 5000) * 100);
  const trustedCents = Math.round(
    policyNumber(policy, "TRUSTED_QUOTE_AUTO_APPROVE_ZAR", 5000) * 100,
  );
  const trustedCustomer = (input.paidInvoiceCount ?? 0) >= 2;

  if (
    input.action === "quote_draft" ||
    input.action === "quote_send" ||
    input.action === "invoice" ||
    input.action === "receipt" ||
    input.action === "chase"
  ) {
    if (input.priceOnRateCard === false) {
      return {
        decision: "hold",
        rule: "off_rate_card",
        reason: "This price is not on the rate card. The owner decides.",
      };
    }
    if (
      amountCents > trustedCents ||
      (amountCents > holdCents && !(trustedCustomer && input.withinAcceptedScope === true))
    ) {
      return {
        decision: "hold",
        rule: "amount_limit",
        reason: `The amount exceeds the standing limit of R${(holdCents / 100).toFixed(0)}. Held for the owner.`,
      };
    }
  }

  const dailyCap = policyNumber(policy, "DAILY_ACTION_CAP", 20);
  if ((input.actionsToday ?? 0) >= dailyCap) {
    return {
      decision: "hold",
      rule: "daily_cap",
      reason: `More than ${dailyCap} actions today. The rest wait for the owner.`,
    };
  }

  const perEnquiry = policyNumber(policy, "OUTBOUND_PER_ENQUIRY_DAY", 3);
  if (OUTBOUND.includes(input.action) && (input.outboundTodayForEnquiry ?? 0) >= perEnquiry) {
    return {
      decision: "hold",
      rule: "outbound_cap",
      reason: `More than ${perEnquiry} outbound emails for this enquiry today. Held.`,
    };
  }

  if (input.action === "subscription_end") {
    return {
      decision: "hold",
      rule: "subscription_end",
      reason: "Ending a subscription is held for the owner.",
    };
  }

  if ((input.complianceFlags ?? []).length) {
    return {
      decision: "hold",
      rule: "compliance",
      reason: `SEAL flagged: ${(input.complianceFlags ?? []).join(", ")}. The owner decides.`,
    };
  }

  return { decision: "allow", rule: "within_policy", reason: "Inside the agent's role and the standing limits." };
}

/**
 * Ask the governor and append the decision to ActionLog. Reads live Policy and
 * today's action count; the pure decision stays in decideGovernor.
 */
export async function checkGovernor(input: GovernorInput): Promise<GovernorResult> {
  const store = await import("./store.server");
  const { createHash } = await import("node:crypto");
  const policy = await store.readPolicy();
  const actionsToday = await store.countActionsToday();
  const outboundTodayForEnquiry = input.enquiryId
    ? await store.countOutboundToday(input.enquiryId)
    : 0;
  const result = decideGovernor({ ...input, actionsToday, outboundTodayForEnquiry }, policy);
  await store.logAction({
    agent: input.agent,
    action: input.action,
    target: input.target ?? input.enquiryId ?? "",
    inputHash: createHash("sha256")
      .update(JSON.stringify({ ...input, actionsToday, outboundTodayForEnquiry }))
      .digest("hex"),
    result: result.reason,
    governorDecision: result.decision,
  });
  return result;
}
