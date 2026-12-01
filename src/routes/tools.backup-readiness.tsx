import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PublicFrame } from "@/components/public/site-frame";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { saveToolResult } from "@/lib/desk/api";
import {
  BACKUP_QUESTIONS,
  backupReportText,
  scoreBackup,
  type Answer,
  type BackupReport,
} from "@/lib/site/backup-readiness";
import { pageHead } from "@/lib/site/seo";

export const Route = createFileRoute("/tools/backup-readiness")({
  head: () =>
    pageHead({
      title: "Backup Readiness Score · Vantage-ARS",
      description:
        "Ten questions, scored honestly. See where a backup plan would fail, and what to close first.",
      path: "/tools/backup-readiness",
    }),
  component: BackupReadinessPage,
});

const CHOICES: { value: Answer; label: string }[] = [
  { value: "yes", label: "Yes" },
  { value: "unsure", label: "Not sure" },
  { value: "no", label: "No" },
];

function BackupReadinessPage() {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [report, setReport] = useState<BackupReport | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const missing = BACKUP_QUESTIONS.filter((question) => !answers[question.id]);
    if (missing.length) {
      setError("Answer all ten questions so the score means something.");
      return;
    }
    const scored = scoreBackup(answers);
    setReport(scored);
    setSaving(true);
    try {
      await saveToolResult({
        data: {
          toolName: "backup_readiness",
          input: JSON.stringify(answers),
          output: backupReportText(scored),
        },
      });
    } catch {
      setError("The score is shown, but it could not be saved. Copy it before leaving.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <PublicFrame>
      <article className="enter-up max-w-3xl py-16">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-accent">
          Free assessment
        </p>
        <h1 className="mt-4 font-serif text-5xl tracking-[-0.03em] sm:text-7xl">
          Backup Readiness Score
        </h1>
        <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted">
          Ten questions about how your backups actually run. The score reflects only your answers —
          it is not an audit and it does not prove a restore works.
        </p>

        <form onSubmit={submit} className="glass mt-8 space-y-5 rounded-2xl p-5">
          {BACKUP_QUESTIONS.map((question, index) => (
            <fieldset key={question.id}>
              <Label asChild>
                <legend className="text-sm font-medium">
                  {index + 1}. {question.question}
                </legend>
              </Label>
              <p className="mt-1 text-xs text-subtle">{question.why}</p>
              <div className="mt-2 flex gap-2">
                {CHOICES.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    aria-pressed={answers[question.id] === choice.value}
                    onClick={() =>
                      setAnswers((current) => ({ ...current, [question.id]: choice.value }))
                    }
                    className={
                      answers[question.id] === choice.value
                        ? "rounded-lg border border-accent bg-accent/15 px-3 py-1.5 text-xs text-accent"
                        : "rounded-lg border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:text-fg"
                    }
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            </fieldset>
          ))}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="cta border-0" disabled={saving}>
            {saving ? "Scoring…" : "Score my backup readiness"}
          </Button>
        </form>

        {report ? (
          <section aria-live="polite" className="panel mt-8 rounded-2xl p-6">
            <p className="font-mono text-xs uppercase tracking-[0.18em] text-accent">{report.band}</p>
            <h2 className="mt-2 font-serif text-3xl">{report.score}/100</h2>
            <p className="mt-2 text-sm text-muted">{report.headline}</p>
            {report.gaps.length ? (
              <ul className="mt-4 space-y-2">
                {report.gaps.map((gap) => (
                  <li key={gap.question} className="border-b border-border pb-2 text-sm">
                    <span className="font-medium">{gap.question}</span>{" "}
                    <span className="text-subtle">({gap.answer})</span>
                    <p className="mt-1 text-xs text-muted">{gap.why}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-muted">No gaps were recorded by these ten questions.</p>
            )}
            <Button asChild className="cta mt-5 border-0">
              <Link to="/support">Open an enquiry about these gaps</Link>
            </Button>
          </section>
        ) : null}
      </article>
    </PublicFrame>
  );
}
