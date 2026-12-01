import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideGovernor, POLICY_DEFAULTS } from "./governor.ts";
import { sealCheck } from "./compliance.ts";
import { invoiceFigure, matchDeposit, overdueStage, quoteFigure } from "./money.ts";
import { parseBankAlert, parseStatementCsv } from "./parser.ts";
import { scoreBackup } from "../site/backup-readiness.ts";
import type { RateCard } from "./types.ts";

const rate: RateCard = {
  id: "rc-voip",
  serviceLine: "VoIP and telecoms",
  unit: "hour (remote)",
  priceZar: 690,
  scopeText: "Remote VoIP and telecoms engineering.",
  exclusions: "Carrier access.",
  vatRule: "VAT only where the written quote says so.",
  active: true,
};

const invoice = {
  id: "inv-1",
  number: "VA-0001",
  reference: "VA-0001",
  totalCents: 138_000,
  status: "sent",
};

describe("money owns the arithmetic", () => {
  it("prices a quote from the published rate and recorded hours", () => {
    const figure = quoteFigure({ rate, hours: 2, vat: false });
    assert.equal(figure.netCents, 138_000);
    assert.equal(figure.vatCents, 0);
    assert.equal(figure.totalCents, 138_000);
  });

  it("adds VAT only when the quote says so", () => {
    const figure = quoteFigure({ rate, hours: 1, vat: true });
    assert.equal(figure.netCents, 69_000);
    assert.equal(figure.vatCents, 10_350);
    assert.equal(figure.totalCents, 79_350);
  });

  it("refuses to price a line that is scoped only", () => {
    assert.throws(() => quoteFigure({ rate: { ...rate, priceZar: null }, hours: 1, vat: false }));
  });

  it("sums invoice lines in cents", () => {
    const figure = invoiceFigure([
      { description: "Work", quantity: 2, unitCents: 69_000, amountCents: 138_000 },
      { description: "Extra", quantity: 1, unitCents: 10_000, amountCents: 10_000 },
    ]);
    assert.equal(figure.totalCents, 148_000);
  });
});

describe("three-way deposit matching", () => {
  const deposit = { amountCents: 138_000, reference: "VA-0001", receivedAt: "2026-12-01T08:00:00Z" };

  it("matches exact reference and exact amount", () => {
    const outcome = matchDeposit(deposit, [invoice]);
    assert.equal(outcome.status, "matched");
    assert.equal(outcome.method, "exact");
  });

  it("proposes a near reference for one-tap approval", () => {
    const outcome = matchDeposit({ ...deposit, reference: "0001" }, [invoice]);
    assert.equal(outcome.status, "ambiguous");
    assert.equal(outcome.method, "fuzzy");
    assert.equal(outcome.status === "ambiguous" ? outcome.invoiceId : null, "inv-1");
  });

  it("leaves an amount-only deposit unmatched", () => {
    const outcome = matchDeposit({ ...deposit, reference: "" }, [invoice]);
    assert.equal(outcome.status, "unmatched");
    assert.equal(outcome.method, "amount_only");
  });

  it("flags a duplicate within 24 hours and never double-marks paid", () => {
    const outcome = matchDeposit(deposit, [invoice], [
      { amountCents: 138_000, reference: "VA-0001", receivedAt: "2026-12-01T02:00:00Z" },
    ]);
    assert.equal(outcome.status, "ambiguous");
    assert.equal(outcome.method, "duplicate");
  });

  it("never matches a paid invoice again", () => {
    const outcome = matchDeposit(deposit, [{ ...invoice, status: "paid" }]);
    assert.equal(outcome.status, "unmatched");
  });
});

describe("overdue ladder", () => {
  const due = "2026-11-01";
  it("steps at the due date, +7, +14 and +21", () => {
    assert.equal(overdueStage(due, new Date("2026-11-02T00:00:00Z")).stage, 1);
    assert.equal(overdueStage(due, new Date("2026-11-09T00:00:00Z")).stage, 2);
    assert.equal(overdueStage(due, new Date("2026-11-16T00:00:00Z")).stage, 3);
    assert.equal(overdueStage(due, new Date("2026-11-23T00:00:00Z")).stage, 4);
    assert.equal(overdueStage(due, new Date("2026-10-01T00:00:00Z")).stage, 0);
  });
});

describe("bank alert parsing never guesses", () => {
  it("reads a real ZAR alert with a reference", () => {
    const parsed = parseBankAlert(
      "FNB: Credit received R1 380.00 from ACME (Pty) Ltd. Reference: VA-0001 on 2026-12-01",
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.amountCents, 138_000);
      assert.equal(parsed.reference, "VA-0001");
      assert.equal(parsed.bank, "FNB");
    }
  });

  it("refuses an alert with no amount", () => {
    const parsed = parseBankAlert("A deposit arrived. Reference: VA-0002");
    assert.equal(parsed.ok, false);
  });

  it("ignores a debit", () => {
    const parsed = parseBankAlert("Debit order R500.00 paid to Vodacom. Ref: VA-0003");
    assert.equal(parsed.ok, false);
  });
});

describe("statement CSV", () => {
  it("imports credits and rejects unreadable rows", () => {
    const csv = [
      "Date,Description,Amount,Reference",
      "2026-12-01,ACME deposit,1380.00,VA-0001",
      "not-a-date,Broken row,100.00,VA-0002",
      "2026-12-02,Fee,-50.00,",
    ].join("\n");
    const result = parseStatementCsv(csv);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].amountCents, 138_000);
    assert.equal(result.rejected.length, 2);
  });
});

describe("governor policy", () => {
  const base = { agent: "ledger", action: "invoice" as const, amountCents: 100_000, priceOnRateCard: true };

  it("always denies a payment out", () => {
    const result = decideGovernor({ agent: "ledger", action: "payment_out" });
    assert.equal(result.decision, "deny");
  });

  it("holds an amount over the standing limit", () => {
    const result = decideGovernor({ ...base, amountCents: 600_000 });
    assert.equal(result.decision, "hold");
    assert.equal(result.rule, "amount_limit");
  });

  it("stops every outbound email when the kill switch is on", () => {
    const result = decideGovernor(
      { agent: "foyer", action: "acknowledge", contactWroteIn: true },
      { ...POLICY_DEFAULTS, KILL_SWITCH_OUTBOUND: "true" },
    );
    assert.equal(result.decision, "deny");
    assert.equal(result.rule, "kill_switch");
  });

  it("denies a contact who never wrote in", () => {
    const result = decideGovernor({ agent: "foyer", action: "acknowledge", contactWroteIn: false });
    assert.equal(result.decision, "deny");
  });

  it("quarantines an injection attempt", () => {
    const result = decideGovernor({
      agent: "foyer",
      action: "acknowledge",
      contactWroteIn: true,
      enquiryFlags: ["injection"],
    });
    assert.equal(result.decision, "deny");
  });

  it("allows the fixed neutral reply to a quarantined enquiry", () => {
    const result = decideGovernor({
      agent: "foyer",
      action: "neutral_acknowledge",
      contactWroteIn: true,
      enquiryFlags: ["injection"],
    });
    assert.equal(result.decision, "allow");
  });

  it("denies an action outside the agent role", () => {
    const result = decideGovernor({ agent: "signal", action: "invoice", amountCents: 0 });
    assert.equal(result.decision, "deny");
  });

  it("holds when the daily action cap is reached", () => {
    const result = decideGovernor({ ...base, actionsToday: 20 });
    assert.equal(result.decision, "hold");
    assert.equal(result.rule, "daily_cap");
  });
});

describe("SEAL", () => {
  it("flags a refund, a discount and an uptime claim", () => {
    const verdict = sealCheck("We can offer a refund and a discount, and 99.9% uptime is guaranteed.");
    assert.equal(verdict.ok, false);
    assert.ok(verdict.flags.includes("refund"));
    assert.ok(verdict.flags.includes("discount"));
    assert.ok(verdict.flags.includes("uptime_claim"));
  });

  it("passes plain wording", () => {
    assert.equal(sealCheck("Your message is on file. A person will review it.").ok, true);
  });
});

describe("backup readiness", () => {
  it("scores only the answers given", () => {
    const report = scoreBackup({
      daily: "yes",
      offsite: "yes",
      restore: "no",
      encrypted: "yes",
      rto: "unsure",
      rpo: "no",
      m365: "yes",
      servers: "yes",
      owner: "yes",
      alert: "no",
    });
    assert.equal(report.score, 64);
    assert.equal(report.band, "fragile");
    assert.ok(report.gaps.some((gap) => gap.question.includes("restore")));
  });
});
