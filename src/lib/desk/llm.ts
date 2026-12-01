/**
 * llm.ts — OpenRouter chat completions for wording only.
 *
 * Walks OPENROUTER_MODELS in order, retries a model on a rate limit or an empty
 * reply, then falls back to the next one. Every reply must be JSON that passes
 * the caller's schema before it is used. If every model fails, the caller's item
 * stays queued and is retried next cycle — this module never invents output.
 *
 * The model is recorded on AgentRun: model, tokens, latency.
 */

import type { Shape } from "./schema.ts";
import { validateShape } from "./schema.ts";

export const DEFAULT_MODELS = [
  "deepseek/deepseek-chat-v3-0324:free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "google/gemma-3-27b-it:free",
];

export function configuredModels(): string[] {
  const raw = process.env.OPENROUTER_MODELS?.trim();
  if (!raw) return DEFAULT_MODELS;
  const list = raw
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);
  return list.length ? list : DEFAULT_MODELS;
}

export type DraftResult<T> =
  | { ok: true; value: T; model: string; tokens: number; latencyMs: number }
  | { ok: false; reason: string; tokens: number; latencyMs: number };

type Attempt = {
  ok: boolean;
  body?: Record<string, unknown>;
  tokens: number;
  reason?: string;
};

async function callModel(
  model: string,
  system: string,
  prompt: string,
  maxTokens: number,
): Promise<Attempt> {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) return { ok: false, tokens: 0, reason: "OPENROUTER_API_KEY is not configured." };
  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "http-referer": "https://vantage-ars.co.za",
        "x-title": "Vantage-ARS",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(25_000),
    });
    const tokens = 0;
    if (response.status === 429 || response.status >= 500) {
      return { ok: false, tokens, reason: `Model ${model} answered ${response.status}.` };
    }
    if (!response.ok) {
      return { ok: false, tokens, reason: `Model ${model} rejected the request (${response.status}).` };
    }
    const payload = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { total_tokens?: number };
    };
    const used = Number(payload.usage?.total_tokens ?? 0);
    const content = payload.choices?.[0]?.message?.content?.trim() ?? "";
    if (!content) return { ok: false, tokens: used, reason: `Model ${model} returned an empty reply.` };
    try {
      const parsed = JSON.parse(content) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, tokens: used, reason: `Model ${model} did not return a JSON object.` };
      }
      return { ok: true, body: parsed as Record<string, unknown>, tokens: used };
    } catch {
      return { ok: false, tokens: used, reason: `Model ${model} returned text that is not JSON.` };
    }
  } catch (error) {
    return {
      ok: false,
      tokens: 0,
      reason: error instanceof Error ? error.message : "The model call failed.",
    };
  }
}

export async function draftJson<T extends Record<string, unknown>>(input: {
  agent: string;
  duty: string;
  system: string;
  prompt: string;
  schema: Shape;
  maxTokens?: number;
}): Promise<DraftResult<T>> {
  const start = Date.now();
  const models = configuredModels();
  let tokens = 0;
  const failures: string[] = [];

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await callModel(model, input.system, input.prompt, input.maxTokens ?? 900);
      tokens += result.tokens;
      if (result.ok && result.body) {
        const validated = validateShape(result.body, input.schema);
        if (validated.ok) {
          const latencyMs = Date.now() - start;
          return { ok: true, value: validated.value as T, model, tokens, latencyMs };
        }
        failures.push(`Model ${model}: ${validated.reason}`);
        break;
      }
      failures.push(result.reason ?? `Model ${model} failed.`);
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  const latencyMs = Date.now() - start;
  const reason = `No model produced valid output. ${failures.join(" ")}`.slice(0, 800);
  return { ok: false, reason, tokens, latencyMs };
}
