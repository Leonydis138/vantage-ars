import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { EmptyState } from "@/components/office/empty-state";
import { PageHeader } from "@/components/office/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { draftQuoteForEnquiry, getDeskPipeline, moveEnquiry } from "@/lib/desk/api";
import type { EnquiryStatus } from "@/lib/desk/types";

export const Route = createFileRoute("/office/desk")({
  loader: () => getDeskPipeline(),
  component: DeskPipeline,
});

const COLUMNS: { status: EnquiryStatus; label: string }[] = [
  { status: "new", label: "New" },
  { status: "qualified", label: "Qualified" },
  { status: "handed_off", label: "Handed off" },
  { status: "quoted", label: "Quoted" },
  { status: "accepted", label: "Accepted" },
  { status: "in_progress", label: "In progress" },
  { status: "delivered", label: "Delivered" },
  { status: "invoiced", label: "Invoiced" },
  { status: "paid", label: "Paid" },
  { status: "closed", label: "Closed" },
  { status: "rejected", label: "Rejected" },
];

const NEXT: Partial<Record<EnquiryStatus, EnquiryStatus>> = {
  new: "qualified",
  qualified: "handed_off",
  handed_off: "quoted",
  quoted: "accepted",
  accepted: "in_progress",
  in_progress: "delivered",
  delivered: "invoiced",
  invoiced: "paid",
  paid: "closed",
};

function DeskPipeline() {
  const enquiries = Route.useLoaderData();
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");

  async function advance(id: string, status: EnquiryStatus) {
    setBusy(id);
    try {
      await moveEnquiry({ data: { id, status } });
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  async function quote(enquiryId: string) {
    setBusy(enquiryId);
    try {
      const result = await draftQuoteForEnquiry({ data: { enquiryId } });
      setNotice(result.detail);
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="enter-up mx-auto max-w-[110rem]">
      <PageHeader
        kicker="Desk · every real enquiry"
        title="The pipeline is the record."
        description="Each column is a real enquiry status. Nothing is seeded: an empty column means no enquiry has reached that step. Moving a card records the change; drafting a quote prices it from the published rate card only."
      />
      {notice ? (
        <p className="mb-4 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm text-accent">
          {notice}
        </p>
      ) : null}

      {enquiries.length === 0 ? (
        <EmptyState
          title="No enquiries yet"
          body="The pipeline fills when a real enquiry arrives by form, chat, email, voicemail or the payment notice form. There is nothing to show until then."
        />
      ) : (
        <div className="flex gap-4 overflow-x-auto pb-4">
          {COLUMNS.map((column) => {
            const cards = enquiries.filter((enquiry) => enquiry.status === column.status);
            return (
              <section key={column.status} className="w-64 shrink-0">
                <header className="mb-2 flex items-center justify-between px-1">
                  <h2 className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                    {column.label}
                  </h2>
                  <span className="font-mono text-[10px] text-subtle">{cards.length}</span>
                </header>
                <div className="space-y-2">
                  {cards.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border/70 px-3 py-6 text-center text-[11px] text-subtle">
                      Empty
                    </p>
                  ) : (
                    cards.map((enquiry) => {
                      const next = NEXT[enquiry.status];
                      return (
                        <article
                          key={enquiry.id}
                          className="rounded-xl border border-border/70 bg-surface p-3 shadow-[var(--shadow-border)]"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-medium">
                              {enquiry.contact?.name ?? "Unknown contact"}
                            </p>
                            <span className="font-mono text-[10px] text-subtle">
                              {enquiry.score}
                            </span>
                          </div>
                          {enquiry.contact?.company ? (
                            <p className="mt-0.5 text-[11px] text-muted">{enquiry.contact.company}</p>
                          ) : null}
                          <p className="mt-2 line-clamp-3 text-[12px] leading-relaxed text-muted">
                            {enquiry.message}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-1">
                            <Badge variant="default">{enquiry.channel}</Badge>
                            {enquiry.serviceLine ? (
                              <Badge variant="accent">{enquiry.serviceLine}</Badge>
                            ) : null}
                            {enquiry.urgency !== "normal" ? (
                              <Badge variant={enquiry.urgency === "critical" ? "danger" : "warn"}>
                                {enquiry.urgency}
                              </Badge>
                            ) : null}
                            {enquiry.flags.includes("injection") ? (
                              <Badge variant="danger">quarantined</Badge>
                            ) : null}
                          </div>
                          {enquiry.nextBestAction ? (
                            <p className="mt-2 text-[11px] leading-relaxed text-subtle">
                              {enquiry.nextBestAction}
                            </p>
                          ) : null}
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {enquiry.status === "qualified" || enquiry.status === "handed_off" ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy === enquiry.id}
                                onClick={() => quote(enquiry.id)}
                              >
                                Draft quote
                              </Button>
                            ) : null}
                            {next ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy === enquiry.id}
                                onClick={() => advance(enquiry.id, next)}
                              >
                                → {next.replaceAll("_", " ")}
                              </Button>
                            ) : null}
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
