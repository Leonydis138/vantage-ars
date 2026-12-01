import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { EmptyState } from "@/components/office/empty-state";
import { PageHeader } from "@/components/office/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getDeskAgentRuns, proposeEvolve, runDeskNow } from "@/lib/desk/api";

export const Route = createFileRoute("/office/agents")({
  loader: () => getDeskAgentRuns(),
  component: AgentRunsPage,
});

function AgentRunsPage() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");

  async function runDesk() {
    setBusy("run");
    try {
      const result = await runDeskNow();
      setNotice(
        `Queue drained ${result.drained} event(s). Daily brief ${result.daily ? "written" : "already current"}.`,
      );
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  async function propose() {
    setBusy("evolve");
    try {
      const result = await proposeEvolve();
      setNotice(result.detail);
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="enter-up mx-auto max-w-6xl">
      <PageHeader
        kicker="Thirteen agents · one owner"
        title="Every run, every model, every error."
        description="Each agent asks the governor before acting and is audited by MIRROR after. The model that drafted wording, the tokens it used and how long it took are recorded here."
        action={
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy === "run"} onClick={runDesk}>
              {busy === "run" ? "Running…" : "Run the desk"}
            </Button>
            <Button variant="ghost" disabled={busy === "evolve"} onClick={propose}>
              Propose one change
            </Button>
          </div>
        }
      />

      {notice ? (
        <p className="mb-4 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm text-accent">
          {notice}
        </p>
      ) : null}

      <section className="mb-8">
        <h2 className="mb-2 font-serif text-2xl">Agent runs</h2>
        {data.runs.length === 0 ? (
          <EmptyState
            title="No agent has run yet"
            body="A run is recorded when a real event reaches the desk — an enquiry, an accepted quote, a deposit. Nothing has arrived yet."
          />
        ) : (
          <div className="overflow-x-auto rounded-xl bg-surface shadow-[var(--shadow-border)]">
            <table className="w-full text-left text-[12px]">
              <thead className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                <tr>
                  <th className="px-3 py-2">Agent</th>
                  <th className="px-3 py-2">Duty</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Model</th>
                  <th className="px-3 py-2">Tokens</th>
                  <th className="px-3 py-2">Latency</th>
                  <th className="px-3 py-2">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.runs.map((run) => (
                  <tr key={run.id}>
                    <td className="px-3 py-2 font-medium uppercase">{run.agent}</td>
                    <td className="px-3 py-2 text-muted">{run.duty}</td>
                    <td className="px-3 py-2">
                      <Badge variant={run.status === "ok" ? "ok" : "warn"}>{run.status}</Badge>
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px] text-subtle">
                      {run.modelUsed ?? "—"}
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px]">{run.tokensUsed}</td>
                    <td className="px-3 py-2 font-mono text-[10px]">{run.latencyMs} ms</td>
                    <td className="px-3 py-2 font-mono text-[10px] text-subtle">
                      {new Date(run.startedAt).toLocaleString("en-ZA")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-serif text-2xl">Governor decisions</h2>
        {data.log.length === 0 ? (
          <EmptyState title="No decisions logged" body="Every allow, hold and deny is appended here as it happens." />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-border)]">
            {data.log.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="text-[12px]">
                    <span className="font-mono uppercase text-accent">{entry.agent}</span>{" "}
                    {entry.action.replaceAll("_", " ")}
                  </p>
                  <p className="truncate text-[11px] text-muted">{entry.result}</p>
                </div>
                <Badge
                  variant={
                    entry.governorDecision === "allow"
                      ? "ok"
                      : entry.governorDecision === "deny"
                        ? "danger"
                        : "warn"
                  }
                >
                  {entry.governorDecision}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
