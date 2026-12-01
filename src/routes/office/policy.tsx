import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { PageHeader } from "@/components/office/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { decideEvolveProposal, getDeskPolicy, saveDeskPolicy, setKillSwitch } from "@/lib/desk/api";

export const Route = createFileRoute("/office/policy")({
  loader: () => getDeskPolicy(),
  component: PolicyPage,
});

const FIELDS: { key: string; label: string; hint: string }[] = [
  { key: "HOLD_OVER_ZAR", label: "Hold any action over (R)", hint: "A single action above this waits for you." },
  { key: "DAILY_ACTION_CAP", label: "Actions per day", hint: "More than this in a day holds the rest." },
  {
    key: "OUTBOUND_PER_ENQUIRY_DAY",
    label: "Outbound emails per enquiry per day",
    hint: "More than this for one enquiry holds.",
  },
  {
    key: "TRUSTED_QUOTE_AUTO_APPROVE_ZAR",
    label: "Paid-customer auto-approve under (R)",
    hint: "A customer with two paid invoices may have a quote under this value auto-approved inside the rate card.",
  },
];

function PolicyPage() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>(data.policy);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const killSwitch = (values.KILL_SWITCH_OUTBOUND ?? "false").toLowerCase() === "true";

  async function save() {
    setBusy(true);
    setNotice("");
    try {
      const result = await saveDeskPolicy({ data: { values } });
      setNotice(result.ok ? `Saved ${result.written.join(", ")}.` : result.error);
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  }

  async function toggleKillSwitch() {
    setBusy(true);
    try {
      await setKillSwitch({ data: { on: !killSwitch } });
      setValues((current) => ({ ...current, KILL_SWITCH_OUTBOUND: String(!killSwitch) }));
      setNotice(!killSwitch ? "Outbound stopped." : "Outbound allowed again.");
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  }

  async function decide(approve: boolean) {
    setBusy(true);
    try {
      const result = await decideEvolveProposal({ data: { approve } });
      setNotice(result.ok ? (approve ? "Proposal applied." : "Proposal rejected.") : result.error);
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="enter-up mx-auto max-w-4xl">
      <PageHeader
        kicker="Governor · starting values"
        title="Limits you set once, and loosen slowly."
        description="Every agent action passes the governor before it happens. These are the standing limits. EVOLVE may propose one change a week; nothing changes until you approve it here."
      />

      {notice ? (
        <p className="mb-4 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm text-accent">
          {notice}
        </p>
      ) : null}

      <section className="mb-6 rounded-xl border border-danger/30 bg-danger/5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-serif text-2xl">Outbound kill switch</h2>
            <p className="mt-1 text-sm text-muted">
              When on, every customer email stops. KEY and your own notices still reach you.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant={killSwitch ? "danger" : "ok"}>{killSwitch ? "Outbound stopped" : "Outbound live"}</Badge>
            <Button variant={killSwitch ? "outline" : "default"} disabled={busy} onClick={toggleKillSwitch}>
              {killSwitch ? "Allow outbound" : "Stop all outbound"}
            </Button>
          </div>
        </div>
      </section>

      {data.proposal && data.proposal.key ? (
        <section className="mb-6 rounded-xl border border-warn/30 bg-warn/5 p-5">
          <h2 className="font-serif text-2xl">EVOLVE proposes one change</h2>
          <p className="mt-2 text-sm text-muted">
            {data.proposal.key}: {data.proposal.from} → {data.proposal.to}
          </p>
          <p className="mt-1 text-sm text-muted">{data.proposal.why}</p>
          <div className="mt-3 flex gap-2">
            <Button disabled={busy} onClick={() => decide(true)}>
              Approve
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => decide(false)}>
              Reject
            </Button>
          </div>
        </section>
      ) : null}

      <section className="rounded-xl bg-surface p-5 shadow-[var(--shadow-border)]">
        <h2 className="font-serif text-2xl">Standing limits</h2>
        <div className="mt-4 space-y-4">
          {FIELDS.map((field) => (
            <label key={field.key} className="block">
              <span className="text-sm font-medium">{field.label}</span>
              <input
                className="mt-1 w-full rounded-lg border border-border bg-bg px-3 py-2 font-mono text-sm"
                value={values[field.key] ?? ""}
                onChange={(event) =>
                  setValues((current) => ({ ...current, [field.key]: event.target.value }))
                }
              />
              <span className="mt-1 block text-[11px] text-subtle">{field.hint}</span>
            </label>
          ))}
        </div>
        <div className="mt-5 flex items-center gap-3">
          <Button disabled={busy} onClick={save}>
            Save limits
          </Button>
          <span className="text-[11px] text-subtle">
            Bank feed: {values.BANK_FEED ?? "none"} · agents never pay out or change banking.
          </span>
        </div>
      </section>
    </div>
  );
}
