import { createFileRoute } from "@tanstack/react-router";

/**
 * Queue runner fallback. The desk already reacts to events immediately; this
 * ten-minute tick drains anything a restart missed and runs the daily and
 * weekly duties. Authenticated by CRON_SECRET.
 */
export const Route = createFileRoute("/api/desk/tick")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { timingSafeEqual } = await import("node:crypto");
        const expected = process.env.CRON_SECRET?.trim() ?? "";
        const header = request.headers.get("authorization") ?? "";
        const presented = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
        const authorised =
          expected.length > 0 &&
          presented.length === expected.length &&
          timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
        if (!authorised) return new Response("Unauthorized", { status: 401 });

        const { runDeskTick } = await import("@/lib/desk/events");
        try {
          const result = await runDeskTick();
          return Response.json({ ok: true, ranAt: new Date().toISOString(), ...result });
        } catch (error) {
          return Response.json(
            { ok: false, error: error instanceof Error ? error.message : "Tick failed." },
            { status: 500 },
          );
        }
      },
    },
  },
} as any);
