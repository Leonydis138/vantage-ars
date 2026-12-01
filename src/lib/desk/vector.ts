/**
 * vector.ts — relevance search over closed Jobs and KnowledgeItems.
 *
 * FORGE uses it to reuse a real prior solution instead of inventing one. The
 * search is lexical relevance over the records that already exist: no embedding
 * service, no fabricated document, and an empty index simply returns nothing.
 */

const STOPWORDS = new Set(
  "the a an and or but if then than that this these those is are was were be been being to of in on at for with from by as it its we you they i our your their not no yes can could should would will just also very more most into about over under out up down off again once here there when where why how all any both each few other some such only own same so too s t".split(
    " ",
  ),
);

function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s")) return word.slice(0, -1);
  return word;
}

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOPWORDS.has(word))
    .map(stem);
}

export function relevance(query: string, document: string): number {
  const wanted = tokens(query);
  if (!wanted.length) return 0;
  const found = new Set(tokens(document));
  let hits = 0;
  for (const token of wanted) if (found.has(token)) hits += 1;
  const coverage = hits / wanted.length;
  const phraseBonus = document.toLowerCase().includes(query.trim().toLowerCase()) ? 0.15 : 0;
  return Math.min(1, coverage * 0.85 + phraseBonus);
}

export type ScoredDocument = { id: string; title: string; text: string; score: number; kind: "knowledge" | "job" };

export async function searchKnowledge(query: string, limit = 5): Promise<ScoredDocument[]> {
  const store = await import("./store.server");
  const items = await store.listKnowledge(500);
  return items
    .map((item) => ({
      id: item.id,
      title: item.title,
      text: `${item.problem}\n${item.solution}\n${item.tags}`,
      kind: "knowledge" as const,
      score: relevance(query, `${item.title} ${item.problem} ${item.solution} ${item.tags}`),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Closed jobs are prior art too, even before they become a knowledge item. */
export async function searchClosedJobs(query: string, limit = 5): Promise<ScoredDocument[]> {
  const store = await import("./store.server");
  const jobs = await store.listJobs(200);
  return jobs
    .filter((job) => job.status === "delivered" || job.status === "closed")
    .map((job) => ({
      id: job.id,
      title: `Job ${job.id.slice(0, 8)}`,
      text: `${job.acceptedScope}\n${job.deliverableText ?? ""}`,
      kind: "job" as const,
      score: relevance(query, `${job.acceptedScope} ${job.deliverableText ?? ""}`),
    }))
    .filter((job) => job.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export async function similarSolutions(query: string, limit = 5): Promise<ScoredDocument[]> {
  const [knowledge, jobs] = await Promise.all([
    searchKnowledge(query, limit),
    searchClosedJobs(query, limit),
  ]);
  return [...knowledge, ...jobs].sort((a, b) => b.score - a.score).slice(0, limit);
}
