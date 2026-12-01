/**
 * schema.ts — a tiny JSON shape validator.
 *
 * Model output is only used after it passes the caller's schema. No library,
 * no coercion: a missing field, a wrong type or an empty string fails.
 */

export type ShapeValue = "string" | "number" | "boolean" | "string[]" | "number[]";
export type Shape = { [key: string]: ShapeValue | Shape };

export type ShapeResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; reason: string };

function checkValue(value: unknown, expected: ShapeValue): string | null {
  switch (expected) {
    case "string":
      return typeof value === "string" && value.trim().length > 0 ? null : "expected a non-empty string";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : "expected a number";
    case "boolean":
      return typeof value === "boolean" ? null : "expected a boolean";
    case "string[]":
      return Array.isArray(value) && value.every((item) => typeof item === "string")
        ? null
        : "expected an array of strings";
    case "number[]":
      return Array.isArray(value) && value.every((item) => typeof item === "number")
        ? null
        : "expected an array of numbers";
    default:
      return "unknown shape";
  }
}

export function validateShape(value: unknown, shape: Shape, path = ""): ShapeResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: `${path || "value"} is not an object` };
  }
  const record = value as Record<string, unknown>;
  for (const [key, expected] of Object.entries(shape)) {
    const field = record[key];
    const where = path ? `${path}.${key}` : key;
    if (typeof expected === "string") {
      const problem = checkValue(field, expected);
      if (problem) return { ok: false, reason: `${where}: ${problem}` };
    } else {
      const nested = validateShape(field, expected, where);
      if (!nested.ok) return nested;
    }
  }
  return { ok: true, value: record };
}
