"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon } from "@/components/icons";

/**
 * "Run the agent now" — the public demo action on the guest Space View.
 *
 * Cost + budget disclosure is part of the button, not fine print: the caption
 * always states the real provider call, its approximate cost, the daily cap and
 * that results are never auto-accepted.
 *
 * Wire behaviour (frozen contract):
 *   click → disabled + "Running on Nexus Auto…"
 *         → POST /api/v1/goals/{goalId}/demo-run
 *           headers: Idempotency-Key: <fresh crypto.randomUUID()>, Content-Type: application/json
 *           body: {}
 *   201   → brief success state; the Space View panel's existing 2s polling
 *           renders the new execution (AgentActivity flashes new ids).
 *   409/429 (and 400/404) → the API's own message (or the projection's
 *           demo_run_note) inline in amber; the button re-enables after a beat.
 *   network failure → "The demo run could not start; try again."
 *
 * While the projection reports demo_run_available=false the button renders
 * disabled with demo_run_note as its caption. Mock mode (simulated data) never
 * renders this button at all — the mock note is shown instead.
 */

const RUN_CAPTION =
  "Public demo action — triggers a real Fireworks Nexus Auto call (≈$0.004), budget-capped 20/day, never auto-accepted.";

const RESET_MS = 6000;

interface DemoRunErrorPayload {
  error?: { code?: string; message?: string };
}

export function RunAgentButton({
  goalId,
  available,
  note,
}: {
  goalId: string;
  available: boolean;
  note: string;
}) {
  const [phase, setPhase] = useState<"idle" | "running" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  function reEnableAfter(ms: number): void {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPhase("idle"), ms);
  }

  async function run(): Promise<void> {
    setPhase("running");
    setMessage(null);
    try {
      const response = await fetch(`/api/v1/goals/${goalId}/demo-run`, {
        method: "POST",
        headers: {
          "Idempotency-Key": crypto.randomUUID(),
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      if (response.status === 201) {
        setPhase("done");
        reEnableAfter(5000);
        return;
      }
      // 400 / 404 / 409 / 429 — surface the API's own words; fall back to the
      // projection's demo note, then to a plain HTTP line. Never invented.
      let apiMessage: string | null = null;
      try {
        const payload = (await response.json()) as DemoRunErrorPayload | null;
        apiMessage = payload?.error?.message ?? null;
      } catch {
        // non-JSON body — fall through to the fallbacks below
      }
      setPhase("error");
      setMessage(apiMessage ?? note ?? `The demo run was not started (HTTP ${response.status}).`);
      reEnableAfter(RESET_MS);
    } catch {
      setPhase("error");
      setMessage("The demo run could not start; try again.");
      reEnableAfter(RESET_MS);
    }
  }

  if (!available) {
    return (
      <div className="run-button run-unavailable">
        <button type="button" className="btn primary" disabled title={note}>
          Run the agent now
        </button>
        <p className="run-caption">{note}</p>
      </div>
    );
  }

  const label =
    phase === "running"
      ? "Running on Nexus Auto…"
      : phase === "done"
        ? "Run complete — newest execution is at the top of the feed"
        : "Run the agent now";

  return (
    <div className="run-button" data-testid="demo-run-button">
      <button
        type="button"
        className={`btn primary run-btn${phase === "done" ? " run-ok" : ""}`}
        onClick={() => {
          void run();
        }}
        disabled={phase === "running"}
      >
        {phase === "done" ? <CheckIcon size={14} /> : null}
        {label}
      </button>
      {phase === "error" && message ? (
        <p className="run-error" role="alert">
          {message}
        </p>
      ) : null}
      <p className="run-caption">{RUN_CAPTION}</p>
    </div>
  );
}
