/**
 * backup-readiness.ts — the ten-question Backup Readiness Score.
 *
 * Pure scoring: the report states only what the visitor answered. It never
 * claims a backup exists, was tested, or can be restored.
 */

export type Answer = "yes" | "unsure" | "no";

export const BACKUP_QUESTIONS: { id: string; question: string; why: string }[] = [
  {
    id: "daily",
    question: "Does an automated backup run at least once a day?",
    why: "A manual copy is the most common cause of a lost week.",
  },
  {
    id: "offsite",
    question: "Is at least one copy kept off-site or in cloud storage?",
    why: "Ransomware and theft take the local copy with the server.",
  },
  {
    id: "restore",
    question: "Has a restore been tested in the last 12 months?",
    why: "An untested backup is a hope, not a recovery.",
  },
  {
    id: "encrypted",
    question: "Are backups encrypted at rest?",
    why: "A backup holds the whole business in one file.",
  },
  {
    id: "rto",
    question: "Do you know how long a recovery may take (RTO)?",
    why: "Without an RTO nobody can decide what to do first.",
  },
  {
    id: "rpo",
    question: "Do you know how much work you may lose (RPO)?",
    why: "RPO decides how often the backup must run.",
  },
  {
    id: "m365",
    question: "Are Microsoft 365 or Google Workspace mailboxes backed up separately?",
    why: "The vendor keeps the service running, not your deleted mail.",
  },
  {
    id: "servers",
    question: "Are servers or NAS devices covered, not only laptops?",
    why: "The systems the business runs on are usually the gap.",
  },
  {
    id: "owner",
    question: "Is one named person responsible for checking backups?",
    why: "Shared responsibility is no responsibility.",
  },
  {
    id: "alert",
    question: "Would you notice a failed backup within 24 hours?",
    why: "Silent failure is how a month disappears.",
  },
];

export type BackupReport = {
  score: number;
  band: "critical" | "fragile" | "sound" | "strong";
  headline: string;
  gaps: { question: string; answer: Answer; why: string }[];
  answers: Record<string, Answer>;
};

export function scoreBackup(answers: Record<string, Answer>): BackupReport {
  const points = (answer: Answer | undefined) => (answer === "yes" ? 10 : answer === "unsure" ? 4 : 0);
  const score = BACKUP_QUESTIONS.reduce((sum, question) => sum + points(answers[question.id]), 0);
  const band: BackupReport["band"] =
    score >= 90 ? "strong" : score >= 70 ? "sound" : score >= 40 ? "fragile" : "critical";
  const headline =
    band === "strong"
      ? "Your answers describe a sound backup position. Keep testing restores."
      : band === "sound"
        ? "Most of the basics are in place. The gaps below are worth closing."
        : band === "fragile"
          ? "There are real gaps. A single failure could cost days of work."
          : "The answers describe a critical position. Treat this as urgent.";
  return {
    score,
    band,
    headline,
    answers,
    gaps: BACKUP_QUESTIONS.filter((question) => answers[question.id] !== "yes").map((question) => ({
      question: question.question,
      answer: answers[question.id] ?? "no",
      why: question.why,
    })),
  };
}

export function backupReportText(report: BackupReport): string {
  return [
    `Backup Readiness Score: ${report.score}/100 (${report.band})`,
    report.headline,
    "",
    "Answers:",
    ...BACKUP_QUESTIONS.map(
      (question) => `- ${question.question} — ${report.answers[question.id] ?? "no"}`,
    ),
    "",
    report.gaps.length
      ? `Gaps:\n${report.gaps.map((gap) => `- ${gap.question} (${gap.answer}) — ${gap.why}`).join("\n")}`
      : "No gaps recorded by these ten questions.",
    "",
    "This score reflects only the answers given. It is not an audit and it does not prove a backup can be restored.",
  ].join("\n");
}
