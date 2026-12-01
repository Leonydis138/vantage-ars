import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { EmptyState } from "@/components/office/empty-state";
import { PageHeader } from "@/components/office/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getDeskKnowledge } from "@/lib/desk/api";

export const Route = createFileRoute("/office/knowledge")({
  loader: () => getDeskKnowledge({ data: {} }),
  component: KnowledgePage,
});

function KnowledgePage() {
  const initial = Route.useLoaderData();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState(initial.items);
  const [matches, setMatches] = useState(initial.matches);
  const [busy, setBusy] = useState(false);

  async function search() {
    setBusy(true);
    try {
      const result = await getDeskKnowledge({ data: { query } });
      setItems(result.items);
      setMatches(result.matches);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="enter-up mx-auto max-w-5xl">
      <PageHeader
        kicker="Learning · from closed real jobs"
        title="Only real work becomes knowledge."
        description="An item is created when a real job is delivered: the customer's problem and the deliverable that solved it. FORGE searches these before writing a new solution. No sample entries exist."
      />

      <div className="mb-6 flex flex-wrap gap-2">
        <input
          className="min-w-64 flex-1 rounded-lg border border-border bg-bg px-3 py-2 text-sm"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search faults, devices, services"
        />
        <Button disabled={busy} onClick={search}>
          {busy ? "Searching…" : "Search"}
        </Button>
      </div>

      {matches.length ? (
        <section className="mb-8">
          <h2 className="mb-2 font-serif text-2xl">Best matches</h2>
          <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-border)]">
            {matches.map((match) => (
              <li key={match.id} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">{match.title}</p>
                  <Badge variant="accent">{match.kind}</Badge>
                </div>
                <p className="mt-1 line-clamp-3 text-[12px] text-muted">{match.text}</p>
                <p className="mt-1 font-mono text-[10px] text-subtle">
                  relevance {(match.score * 100).toFixed(0)}%
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <h2 className="mb-2 font-serif text-2xl">Knowledge base</h2>
        {items.length === 0 ? (
          <EmptyState
            title="No knowledge items yet"
            body="The first item is written when a real accepted job is delivered. Until then the base stays empty and FORGE works from the customer's own words."
          />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-border)]">
            {items.map((item) => (
              <li key={item.id} className="px-4 py-4">
                <p className="text-sm font-medium">{item.title}</p>
                <p className="mt-1 text-[11px] text-subtle">
                  {new Date(item.createdAt).toLocaleDateString("en-ZA")} · {item.tags || "untagged"}
                </p>
                <p className="mt-2 text-[12px] leading-relaxed text-muted">{item.problem}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
