/**
 * mail.ts — outbound send and inbound verification.
 *
 * Outbound reuses the repository's verified SMTP path. Inbound is authenticated
 * by INBOUND_SHARED_SECRET: a forwarded bank alert or customer email that
 * cannot prove the secret is refused before anything is written.
 */

import { timingSafeEqual } from "node:crypto";

export async function sendCustomer(input: {
  to: string;
  subject: string;
  body: string;
}): Promise<{ ok: boolean; error?: string }> {
  const { sendCustomerMail } = await import("../office/smtp.server");
  return sendCustomerMail(input.to, input.subject, input.body);
}

export async function sendOwner(
  subject: string,
  body: string,
): Promise<{ ok: boolean; error?: string }> {
  const { sendFounderMail } = await import("../office/smtp.server");
  return sendFounderMail(subject, body);
}

export function inboundSecretConfigured(): boolean {
  return Boolean(process.env.INBOUND_SHARED_SECRET?.trim());
}

/** Constant-time check of the shared secret on an inbound webhook. */
export function verifyInboundSecret(presented: string | null | undefined): boolean {
  const expected = process.env.INBOUND_SHARED_SECRET?.trim();
  if (!expected) return false;
  const given = (presented ?? "").trim();
  if (given.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function unsubscribeLine(): string {
  return "\n\nYou are receiving this because you wrote to Vantage-ARS. Reply STOP to opt out, or ask us to delete your details (POPIA).";
}
