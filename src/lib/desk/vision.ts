/**
 * vision.ts — OCR for an uploaded screenshot or photo.
 *
 * Extracts error codes, model numbers and visible text, and attaches the
 * structured result to the enquiry. If no vision model is configured, or the
 * model cannot read the image, the extraction is marked failed: no text is
 * invented and nothing is attached.
 */

import { validateShape } from "./schema.ts";

export type VisionExtract = {
  text: string;
  errorCodes: string[];
  modelNumbers: string[];
};

export type VisionResult =
  | { ok: true; extract: VisionExtract; model: string }
  | { ok: false; reason: string };

const SHAPE = {
  text: "string" as const,
  error_codes: "string[]" as const,
  model_numbers: "string[]" as const,
};

export async function extractImage(input: {
  dataUrl: string;
  agent?: string;
}): Promise<VisionResult> {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) return { ok: false, reason: "No vision model is configured. Nothing was read." };
  const model = process.env.OPENROUTER_VISION_MODEL?.trim() || "google/gemini-2.0-flash-exp:free";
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
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You read screenshots and photographs of IT equipment. Return JSON only: {text, error_codes, model_numbers}. Copy only what is visible. Never guess a code, a number or a word that is not legible; leave it out.",
          },
          {
            role: "user",
            content: [
              { type: "text", text: "Extract the visible text, error codes and model numbers." },
              { type: "image_url", image_url: { url: input.dataUrl } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return { ok: false, reason: `The vision model answered ${response.status}.` };
    const payload = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const content = payload.choices?.[0]?.message?.content?.trim() ?? "";
    if (!content) return { ok: false, reason: "The vision model returned nothing." };
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return { ok: false, reason: "The vision model did not return JSON." };
    }
    const validated = validateShape(parsed, SHAPE);
    if (!validated.ok) return { ok: false, reason: validated.reason };
    const record = validated.value;
    return {
      ok: true,
      model,
      extract: {
        text: String(record.text),
        errorCodes: (record.error_codes as string[]).map((code) => code.trim()).filter(Boolean),
        modelNumbers: (record.model_numbers as string[]).map((item) => item.trim()).filter(Boolean),
      },
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "The vision call failed.",
    };
  }
}
