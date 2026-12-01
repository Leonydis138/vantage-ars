/**
 * parser.ts — bank alert emails/SMS and statement CSVs into deposit candidates.
 *
 * The parser never guesses an amount or a reference. If a required field is
 * missing or the format is unfamiliar, the candidate is returned as unmatched
 * with the reason, so the owner sees it instead of the desk inventing a value.
 */

export type ParsedAlert = {
  ok: true;
  amountCents: number;
  reference: string;
  receivedAt: string;
  bank: string | null;
};

export type ParseFailure = { ok: false; reason: string; raw: string };

export type ParsedCandidate = ParsedAlert | ParseFailure;

function parseAmount(text: string): number | null {
  const match =
    text.match(/(?:ZAR|R)\s?([\d][\d\s,]*(?:\.\d{2})?)/i) ??
    text.match(/amount\s*(?:of\s*)?(?:ZAR|R)?\s?([\d][\d\s,]*(?:\.\d{2})?)/i);
  if (!match) return null;
  const value = Number(match[1].replace(/[\s,]/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}

function parseReference(text: string): string {
  const va = text.match(/\bVA-Q?-?\d{3,6}\b/i);
  if (va) return va[0].toUpperCase().replace(/^VA(\d)/, "VA-$1");
  const labelled = text.match(/\b(?:reference|ref|payment\s+reference)\b[:\s#-]*([A-Z0-9][A-Z0-9\-/]{2,30})/i);
  return labelled ? labelled[1].toUpperCase() : "";
}

function parseDate(text: string): string | null {
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
  if (iso) {
    const value = new Date(`${iso[1]}T${iso[2] ?? "00:00:00"}Z`);
    if (!Number.isNaN(value.getTime())) return value.toISOString();
  }
  const named = text.match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{4})\b/i);
  if (named) {
    const value = new Date(`${named[2]} ${named[1]}, ${named[3]} 00:00:00 UTC`);
    if (!Number.isNaN(value.getTime())) return value.toISOString();
  }
  return null;
}

/** A forwarded bank deposit alert (email body or SMS text). */
export function parseBankAlert(text: string, receivedAt = new Date().toISOString()): ParsedCandidate {
  const raw = text.trim();
  if (!raw) return { ok: false, reason: "Empty alert.", raw };
  const amountCents = parseAmount(raw);
  if (amountCents === null) {
    return { ok: false, reason: "No amount found. The alert is unmatched and sent to the owner.", raw };
  }
  const credit = /(credit|deposit|received|inward|paid in)/i.test(raw);
  const debit = /(debit|withdrawal|outgoing|paid out|purchase)/i.test(raw);
  if (debit && !credit) {
    return { ok: false, reason: "This looks like a debit, not a deposit.", raw };
  }
  const reference = parseReference(raw);
  const stamp = parseDate(raw) ?? receivedAt;
  const bank = raw.match(/\b(FNB|Nedbank|Standard Bank|Absa|Capitec|Investec|TymeBank|Discovery Bank|Bank Zero)\b/i)?.[0] ?? null;
  return { ok: true, amountCents, reference, receivedAt: stamp, bank };
}

/* --------------------------------------------------------------- statements */

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.trim().replace(/^"|"$/g, ""));
}

export type StatementRow = {
  date: string;
  description: string;
  amountCents: number;
  reference: string;
};

/**
 * Parse an owner-uploaded bank statement CSV. Accepts the common South African
 * layouts: a header naming date/description/amount (or debit/credit), or a
 * headerless file of date, description, amount.
 */
export function parseStatementCsv(csv: string): {
  rows: StatementRow[];
  rejected: { line: number; reason: string }[];
} {
  const lines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const rows: StatementRow[] = [];
  const rejected: { line: number; reason: string }[] = [];
  if (!lines.length) return { rows, rejected };

  const header = splitCsvLine(lines[0]).map((cell) => cell.toLowerCase());
  const hasHeader = header.some((cell) => /date|description|amount|debit|credit|reference/.test(cell));
  const index = (names: string[]) => header.findIndex((cell) => names.some((name) => cell === name || cell.includes(name)));

  const dateIdx = hasHeader ? index(["date", "transaction date", "value date"]) : 0;
  const descIdx = hasHeader ? index(["description", "details", "narrative", "transaction"]) : 1;
  const amountIdx = hasHeader ? index(["amount", "value"]) : 2;
  const creditIdx = hasHeader ? index(["credit", "money in", "deposit"]) : -1;
  const refIdx = hasHeader ? index(["reference", "ref", "our reference", "their reference"]) : -1;

  const body = hasHeader ? lines.slice(1) : lines;
  body.forEach((line, position) => {
    const lineNumber = position + (hasHeader ? 2 : 1);
    const cells = splitCsvLine(line);
    const dateText = dateIdx >= 0 ? cells[dateIdx] : "";
    const parsedDate = dateText ? parseDate(dateText) : null;
    if (!parsedDate) {
      rejected.push({ line: lineNumber, reason: "No readable date." });
      return;
    }
    const description = descIdx >= 0 ? (cells[descIdx] ?? "") : "";
    let amountCents: number | null = null;
    if (creditIdx >= 0 && cells[creditIdx]) {
      const value = Number(cells[creditIdx].replace(/[^\d.-]/g, ""));
      if (Number.isFinite(value) && value > 0) amountCents = Math.round(value * 100);
    }
    if (amountCents === null && amountIdx >= 0) {
      const value = Number((cells[amountIdx] ?? "").replace(/[^\d.-]/g, ""));
      if (Number.isFinite(value) && value > 0) amountCents = Math.round(value * 100);
    }
    if (amountCents === null) {
      rejected.push({ line: lineNumber, reason: "No positive amount (debits and blanks are skipped)." });
      return;
    }
    const reference = refIdx >= 0 && cells[refIdx] ? cells[refIdx].toUpperCase() : parseReference(description);
    rows.push({ date: parsedDate, description, amountCents, reference });
  });
  return { rows, rejected };
}
