import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { EmptyState } from "@/components/office/empty-state";
import { PageHeader } from "@/components/office/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { confirmDeposit, dismissDeposit, getDeskDeposits, uploadStatement } from "@/lib/desk/api";
import { formatZar } from "@/lib/desk/money";

export const Route = createFileRoute("/office/deposits")({
  loader: () => getDeskDeposits(),
  component: DepositsPage,
});

function zar(amount: number): string {
  return formatZar(Math.round(amount * 100));
}

function DepositsPage() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const [csv, setCsv] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");

  const matched = data.deposits.filter((deposit) => deposit.matchStatus === "matched");
  const ambiguous = data.deposits.filter((deposit) => deposit.matchStatus === "ambiguous");
  const unmatched = data.deposits.filter((deposit) => deposit.matchStatus === "unmatched");

  async function importCsv() {
    setBusy("csv");
    setNotice("");
    try {
      const result = await uploadStatement({ data: { csv } });
      if (!result.ok) setNotice(result.error);
      else {
        setNotice(
          `${result.imported} deposit(s) imported from the statement.${
            result.rejected.length ? ` ${result.rejected.length} row(s) could not be read.` : ""
          }`,
        );
        setCsv("");
      }
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  async function approve(depositId: string, invoiceId: string | null) {
    if (!invoiceId) return;
    setBusy(depositId);
    try {
      const result = await confirmDeposit({ data: { depositId, invoiceId } });
      setNotice(result.detail);
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  async function dismiss(depositId: string) {
    setBusy(depositId);
    try {
      const result = await dismissDeposit({ data: { depositId } });
      setNotice(result.detail);
      await router.invalidate();
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="enter-up mx-auto max-w-6xl">
      <PageHeader
        kicker="Read-only observation"
        title="Deposits are observed, never moved."
        description="No agent can pay out, change a beneficiary or touch the bank. Money moves only by the owner's standing order inside the bank. This page reads a forwarded alert or an uploaded statement and reports what it expects to have arrived."
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl bg-surface p-4 shadow-[var(--shadow-border)]">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">Bank feed</p>
          <p className="mt-1 text-sm">{data.bankFeed === "none" ? "Not connected" : data.bankFeed}</p>
          <p className="mt-1 text-[11px] text-subtle">Read-only. No payment scope exists.</p>
        </div>
        <div className="rounded-xl bg-surface p-4 shadow-[var(--shadow-border)]">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">Alerts inbox</p>
          <p className="mt-1 text-sm">{data.paymentsInbox}</p>
          <p className="mt-1 text-[11px] text-subtle">Forwarded bank alerts are parsed here.</p>
        </div>
        <div className="rounded-xl bg-surface p-4 shadow-[var(--shadow-border)]">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">Expected</p>
          <p className="mt-1 text-sm">{data.invoices.length} open invoice(s)</p>
          <p className="mt-1 text-[11px] text-subtle">
            {zar(data.invoices.reduce((sum, invoice) => sum + invoice.totalZar, 0))} outstanding
          </p>
        </div>
      </div>

      {notice ? (
        <p className="mb-4 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-sm text-accent">
          {notice}
        </p>
      ) : null}

      <section className="mb-8">
        <h2 className="mb-2 font-serif text-2xl">Statement CSV</h2>
        <p className="mb-3 text-sm text-muted">
          Upload or paste a statement export. Rows are matched by exact reference and exact amount;
          a near reference waits for your one tap; an amount alone is left unmatched.
        </p>
        <textarea
          className="min-h-32 w-full rounded-xl border border-border bg-bg p-3 font-mono text-xs"
          value={csv}
          onChange={(event) => setCsv(event.target.value)}
          placeholder="Date,Description,Amount,Reference"
        />
        <Button className="mt-2" disabled={busy === "csv" || !csv.trim()} onClick={importCsv}>
          {busy === "csv" ? "Importing…" : "Import statement"}
        </Button>
      </section>

      <section className="mb-8">
        <h2 className="mb-2 font-serif text-2xl">Ambiguous · waiting for you</h2>
        {ambiguous.length === 0 ? (
          <EmptyState title="Nothing ambiguous" body="A near reference or a possible duplicate appears here for one-tap approval." />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-border)]">
            {ambiguous.map((deposit) => (
              <li key={deposit.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{zar(deposit.amountZar)}</p>
                  <p className="text-[11px] text-muted">
                    Reference “{deposit.referenceText || "(none)"}” · {deposit.matchMethod}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={busy === deposit.id || !deposit.matchedInvoice}
                    onClick={() => approve(deposit.id, deposit.matchedInvoice)}
                  >
                    {deposit.matchedInvoice ? "Approve match" : "Pick an invoice"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === deposit.id}
                    onClick={() => dismiss(deposit.id)}
                  >
                    Leave unmatched
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mb-8">
        <h2 className="mb-2 font-serif text-2xl">Unmatched</h2>
        {unmatched.length === 0 ? (
          <EmptyState title="Nothing unmatched" body="A deposit with no usable reference or no matching invoice appears here." />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-border)]">
            {unmatched.map((deposit) => (
              <li key={deposit.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{zar(deposit.amountZar)}</p>
                  <p className="text-[11px] text-muted">
                    Reference “{deposit.referenceText || "(none)"}” · {deposit.matchMethod}
                  </p>
                </div>
                <Badge variant="warn">no invoice marked paid</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-serif text-2xl">Matched</h2>
        {matched.length === 0 ? (
          <EmptyState title="No matched deposits" body="A deposit appears here only after an exact reference and amount, or after your approval." />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface shadow-[var(--shadow-border)]">
            {matched.map((deposit) => (
              <li key={deposit.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{zar(deposit.amountZar)}</p>
                  <p className="text-[11px] text-muted">
                    {new Date(deposit.receivedAt).toLocaleString("en-ZA")} · {deposit.matchMethod}
                  </p>
                </div>
                <Badge variant="ok">matched</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
