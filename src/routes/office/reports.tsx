import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { EmptyState } from "@/components/office/empty-state";
import { PageHeader } from "@/components/office/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { generateDeskReport, getDeskReports } from "@/lib/desk/api";

export const Route = createFileRoute("/office/reports")({
  loader: () => getDeskReports(),
  component: ReportsPage,
});

function ReportsPage() {
  const reports = Route.useLoaderData();
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");

  async function generate(type: "daily" | "weekly") {
    setBusy(type);
    try {
      const result = await generateDeskReport({ data: { type } });
      setNotice(result.detail);
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="enter-up mx-auto max-w-5xl">
      <PageHeader
        kicker="Briefs · real records only"
        title="What the desk actually did."
        description="Daily and weekly briefs are written from real enquiries, invoices and deposits. A quiet week produces a quiet brief — nothing is padded with sample numbers."
        action={
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy === "daily"} onClick={() => generate("daily")}>
              {busy === "daily" ? "Writing…" : "Daily brief"}
            </Button>
            <Button variant="outline" disabled={busy === "weekly"} onClick={() => generate("weekly")}>
              {busy === "weekly" ? "Writing…" : "Weekly brief"}
            </Button>
          </div>
        }
      />

      {notice ? (
        <p className="mb-4 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm text-accent">
          {notice}
        </p>
      ) : null}

      {reports.length === 0 ? (
        <EmptyState
          title="No reports yet"
          body="The first daily brief is written by the queue runner, or you can generate one now."
        />
      ) : (
        <div className="space-y-4">
          {reports.map((report) => (
            <article key={report.id} className="rounded-xl bg-surface p-5 shadow-[var(--shadow-border)]">
              <div className="flex items-center justify-between gap-3">
                <Badge variant={report.type === "daily" ? "accent" : "default"}>{report.type}</Badge>
                <p className="font-mono text-[10px] text-subtle">
                  {new Date(report.createdAt).toLocaleString("en-ZA")}
                </p>
              </div>
              <pre className="mt-3 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-muted">
                {report.body}
              </pre>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
