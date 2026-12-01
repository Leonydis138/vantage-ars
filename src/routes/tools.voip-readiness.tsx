import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PublicFrame } from "@/components/public/site-frame";
import { Button } from "@/components/ui/button";
import { saveToolResult } from "@/lib/desk/api";
import { pageHead } from "@/lib/site/seo";

export const Route = createFileRoute("/tools/voip-readiness")({
  head: () =>
    pageHead({
      title: "VoIP Readiness Test · Vantage-ARS",
      description:
        "Measure the browser's round-trip time and jitter to our desk. A real measurement, not a simulated score.",
      path: "/tools/voip-readiness",
    }),
  component: VoipReadinessPage,
});

type Measurement = { min: number; average: number; jitter: number; samples: number[] };

function measure(samples: number[]): Measurement {
  const min = Math.min(...samples);
  const average = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  const deltas = samples.slice(1).map((value, index) => Math.abs(value - samples[index]));
  const jitter = deltas.length ? deltas.reduce((sum, value) => sum + value, 0) / deltas.length : 0;
  return { min, average, jitter, samples };
}

function band(measurement: Measurement): { label: string; tone: string; advice: string } {
  if (measurement.average < 80 && measurement.jitter < 30) {
    return {
      label: "Good for a browser-based call",
      tone: "text-ok",
      advice: "Round-trip and jitter are both low from this network.",
    };
  }
  if (measurement.average < 180 && measurement.jitter < 60) {
    return {
      label: "Workable, with caveats",
      tone: "text-warn",
      advice: "Calls may work, but quality could dip under load or on Wi-Fi.",
    };
  }
  return {
    label: "Likely to sound poor",
    tone: "text-danger",
    advice: "High round-trip or jitter usually shows up as clipping and delay.",
  };
}

function VoipReadinessPage() {
  const [result, setResult] = useState<Measurement | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    setRunning(true);
    setError("");
    setResult(null);
    const samples: number[] = [];
    try {
      for (let i = 0; i < 6; i += 1) {
        const start = performance.now();
        const response = await fetch(`/api/health?probe=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) throw new Error("The desk did not answer.");
        await response.arrayBuffer();
        samples.push(Math.round((performance.now() - start) * 10) / 10);
      }
      const measurement = measure(samples);
      setResult(measurement);
      await saveToolResult({
        data: {
          toolName: "voip_readiness",
          input: "6 browser round-trips to /api/health",
          output: JSON.stringify(measurement),
        },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The test could not run.");
    } finally {
      setRunning(false);
    }
  }

  const verdict = result ? band(result) : null;

  return (
    <PublicFrame>
      <article className="enter-up max-w-3xl py-16">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-accent">
          Free browser test
        </p>
        <h1 className="mt-4 font-serif text-5xl tracking-[-0.03em] sm:text-7xl">
          VoIP readiness test
        </h1>
        <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted">
          Six real round-trips from this browser to the Vantage-ARS desk. It measures the path your
          browser actually uses — useful, but it is not a SIP probe and it cannot see inside your
          phone system.
        </p>

        <div className="glass mt-8 rounded-2xl p-5">
          <Button type="button" className="cta border-0" disabled={running} onClick={run}>
            {running ? "Measuring…" : "Run the test"}
          </Button>
          {error ? (
            <p role="alert" className="mt-3 text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>

        {result && verdict ? (
          <section aria-live="polite" className="panel mt-8 rounded-2xl p-6">
            <p className={`font-mono text-xs uppercase tracking-[0.18em] ${verdict.tone}`}>
              {verdict.label}
            </p>
            <dl className="mt-4 grid gap-3 sm:grid-cols-3">
              <div>
                <dt className="text-xs uppercase tracking-[0.16em] text-subtle">Best round-trip</dt>
                <dd className="mt-1 font-mono text-2xl">{result.min} ms</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-[0.16em] text-subtle">Average</dt>
                <dd className="mt-1 font-mono text-2xl">{Math.round(result.average)} ms</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-[0.16em] text-subtle">Jitter</dt>
                <dd className="mt-1 font-mono text-2xl">{Math.round(result.jitter)} ms</dd>
              </div>
            </dl>
            <p className="mt-3 text-sm text-muted">{verdict.advice}</p>
            <p className="mt-2 font-mono text-[11px] text-subtle">
              Samples: {result.samples.map((sample) => `${sample} ms`).join(" · ")}
            </p>
            <Button asChild className="cta mt-5 border-0">
              <Link to="/support">Open an enquiry about call quality</Link>
            </Button>
          </section>
        ) : null}
      </article>
    </PublicFrame>
  );
}
