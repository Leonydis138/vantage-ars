import { createFileRoute } from "@tanstack/react-router";

/**
 * Inbound desk endpoint.
 *
 * One authenticated door for the three machine sources:
 *   kind=email       a forwarded customer email (Cloudflare Email Routing)
 *   kind=voicemail   a telephony provider's voicemail, with its transcript
 *   kind=bank_alert  a forwarded bank deposit alert
 *
 * Authenticated by INBOUND_SHARED_SECRET. Nothing is written before the secret
 * is verified. A voicemail without a transcript is never transcribed by
 * invention: it is held for the owner and a real transcription service.
 */
export const Route = createFileRoute("/api/inbound/desk")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { verifyInboundSecret } = await import("@/lib/desk/mail");
        const header = request.headers.get("authorization") ?? "";
        const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
        const presented = request.headers.get("x-inbound-secret") ?? bearer;
        if (!verifyInboundSecret(presented)) {
          return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
        }

        let body: Record<string, unknown>;
        try {
          body = (await request.json()) as Record<string, unknown>;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
        }
        const kind = String(body.kind ?? "").trim();
        const store = await import("@/lib/desk/store.server");

        if (kind === "bank_alert") {
          const { recordDepositAlert } = await import("@/lib/desk/events");
          const text = String(body.text ?? "").slice(0, 20_000);
          if (!text.trim()) return Response.json({ ok: false, error: "No alert text" }, { status: 400 });
          const result = await recordDepositAlert(text, String(body.source ?? "bank alert"));
          return Response.json(result, { status: result.ok ? 200 : 202 });
        }

        if (kind === "email") {
          const email = String(body.from ?? "").trim().toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return Response.json({ ok: false, error: "A real from address is required." }, { status: 400 });
          }
          const text = String(body.text ?? "").slice(0, 40_000);
          if (!text.trim()) return Response.json({ ok: false, error: "No message text" }, { status: 400 });
          const subject = String(body.subject ?? "").slice(0, 300);
          const name = String(body.name ?? "").trim() || email.split("@")[0];
          const headers = String(body.headers ?? "").slice(0, 4000);

          // Thread by the reference the customer quoted, never by a guess.
          const reference = `${subject} ${headers}`.match(/\bVA-Q?-?\d{3,6}\b/i)?.[0] ?? "";
          const existing = reference ? await store.enquiryByDocumentNumber(reference) : null;
          if (existing) {
            await store.addMessage({
              enquiryId: existing.id,
              direction: "in",
              channel: "email",
              subject,
              body: text,
              headers,
            });
            const { emit } = await import("@/lib/desk/events");
            await emit("enquiry.inbound", "enquiry", existing.id);
            return Response.json({ ok: true, enquiryId: existing.id, threaded: true });
          }

          const { intakeEnquiry } = await import("@/lib/desk/events");
          const created = await intakeEnquiry({
            name,
            email,
            channel: "email",
            message: text,
            subject,
            headers,
            consentToContact: true,
          });
          return Response.json({ ok: true, ...created, threaded: false });
        }

        if (kind === "voicemail") {
          const email = String(body.from ?? "").trim().toLowerCase();
          const transcript = String(body.transcript ?? "").trim();
          const caller = String(body.name ?? "").trim() || String(body.caller ?? "").trim();
          if (!transcript) {
            await store.recordToolResult({
              toolName: "voicemail_untranscribed",
              input: `${caller || "unknown caller"} ${email}`.trim(),
              output: "No transcript was supplied. Nothing was invented; the recording waits for the owner or a transcription service.",
            });
            return Response.json(
              { ok: false, held: true, reason: "No transcript supplied." },
              { status: 202 },
            );
          }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return Response.json(
              { ok: false, held: true, reason: "Voicemail has no usable email; held for the owner." },
              { status: 202 },
            );
          }
          const { intakeEnquiry } = await import("@/lib/desk/events");
          const created = await intakeEnquiry({
            name: caller || email.split("@")[0],
            email,
            channel: "voicemail",
            message: `Voicemail transcript:\n${transcript.slice(0, 8000)}`,
            subject: "Voicemail",
            consentToContact: true,
          });
          return Response.json({ ok: true, ...created });
        }

        return Response.json({ ok: false, error: "Unknown kind" }, { status: 400 });
      },
    },
  },
} as any);
