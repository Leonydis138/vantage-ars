/**
 * The one attribution line. Stamped on every page footer and every generated
 * document — quotes, invoices, receipts, reports, deliverables.
 */
export const ATTRIBUTION = "Authored by Juan-Louw Greyling, juanlouw.greyling@gmail.com";

export function stamped(body: string): string {
  return `${body.trimEnd()}\n\n${ATTRIBUTION}`;
}
