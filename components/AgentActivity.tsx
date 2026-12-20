"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { IdChip } from "@/components/IdChip";
import { RunAgentButton } from "@/components/RunAgentButton";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";
import { InfoIcon } from "@/components/icons";
import type { SpaceViewAgentActivity, SpaceViewExecutionSummary } from "@/lib/store/types";

/**
 * Agent activity — the live Fireworks Nexus Auto feed (the centerpiece of the
 * public Space View).
 *
 * Everything rendered comes from the projection's `agent_activity`: served
 * models, requested model, total spend, per-execution latency/cost/evidence/
 * verification. No number is computed locally beyond unit formatting; a null
 * field renders as an em dash or an explicit "not … yet" label, never a fake
 * value. Simulated rows keep a visible `simulated` tag.
 *
 * Presentation: each execution is a flight-strip row in one aligned grid —
 * status light, task, served-model chip, latency, cost, evidence anchors,
 * verification, start time — so a column can be read straight down.
 *
 * New execution ids that appear through the 2s polling get a brief highlight
 * flash (`.flash`) so a demo run is seen landing.
 *
 * `activity` is typed non-optional on the projection, but the panel narrows it
 * defensively: an absent field renders the empty state and no run button —
 * never fabricated data.
 */

const MAX_SHOWN = 8;

/* ------------------------------------------------------------------ *
 * Deterministic formatting (server render and hydration must agree)
 * ------------------------------------------------------------------ */

function formatCost(usd: number | null | undefined): string {
  return typeof usd === "number" && Number.isFinite(usd) ? `$${usd.toFixed(4)}` : "—";
}

function formatLatency(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}m ${String(rest).padStart(2, "0")}s`;
}

function formatClock(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return `${parsed.toISOString().slice(11, 19)}Z`;
}

function relativeTime(iso: string, now: number): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const seconds = Math.max(0, Math.floor((now - parsed.getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/**
 * Relative created time ("3 min ago") computed only after mount, so the server
 * markup (absolute UTC clock, deterministic) and client hydration always agree.
 * The absolute timestamp stays available on the title attribute.
 */
function RelativeTime({ iso }: { iso: string }) {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setLabel(relativeTime(iso, Date.now()));
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, [iso]);
  return (
    <time dateTime={iso} title={iso}>
      {label ?? formatClock(iso)}
    </time>
  );
}

/* ------------------------------------------------------------------ *
 * Per-execution presentation
 * ------------------------------------------------------------------ */

function executionTone(execution: SpaceViewExecutionSummary): StatusTone {
  if (execution.status === "completed") return "ok";
  if (execution.status === "failed" || execution.status === "timed_out") return "failed";
  if (execution.status === "running" || execution.status === "queued") return "active";
  return "neutral";
}

function ExecutionRow({
  goalId,
  execution,
  flash,
}: {
  goalId: string;
  execution: SpaceViewExecutionSummary;
  flash: boolean;
}) {
  const dossierHref = `/goals/${goalId}/dossier#criterion-evidence`;
  const running = execution.status === "running" || execution.status === "queued";
  const hasModel = execution.model !== null && execution.model.length > 0;
  const servedLabel = hasModel ? execution.model : running ? "routing…" : "not recorded";
  const servedTitle = hasModel
    ? `served by ${execution.model}`
    : running
      ? "the router has not reported a served model yet"
      : "served model not recorded";
  const evidence =
    typeof execution.evidence_count === "number"
      ? `${execution.evidence_count} anchor${execution.evidence_count === 1 ? "" : "s"}`
      : "not recorded";
  const evidenceTitle =
    typeof execution.evidence_count === "number"
      ? `${execution.evidence_count} evidence anchor${execution.evidence_count === 1 ? "" : "s"} on the draft version`
      : "evidence count not recorded";
  const verification =
    execution.verification_result === "passed" ? (
      <StatusChip tone="ok" title="Latest deterministic verification on the draft version">
        passed
      </StatusChip>
    ) : execution.verification_result === "failed" ? (
      <StatusChip tone="failed" title="Latest deterministic verification on the draft version">
        failed
      </StatusChip>
    ) : execution.verification_result === "inconclusive" ? (
      <StatusChip
        tone="waiting"
        title="Latest deterministic verification ran but could not conclude: the check set found gaps (e.g. uncovered criteria)"
      >
        inconclusive
      </StatusChip>
    ) : (
      <StatusChip tone="neutral">not verified</StatusChip>
    );
  const detail = [
    `execution ${execution.id}`,
    `task ${execution.task_id}`,
    `provider ${execution.provider}`,
    `runtime ${execution.runtime_id ?? "not recorded"}`,
    `requested model ${execution.requested_model}`,
    `mode ${execution.execution_mode ?? "not recorded"}`,
    execution.artifact_version_id
      ? `draft version ${execution.artifact_version_id}`
      : "no draft version",
    execution.simulated ? "simulated row" : "live row",
  ].join(" · ");

  return (
    <div
      className={`aa-row${flash ? " flash" : ""}`}
      data-execution-id={execution.id}
      title={detail}
    >
      <div className="aa-cell aa-cell-status">
        <StatusChip tone={executionTone(execution)} pulse={running}>
          {running ? "running" : execution.status}
        </StatusChip>
      </div>
      <div className="aa-cell aa-cell-task">
        <span className="aa-task-title">{execution.task_title}</span>
        <span className="aa-task-sub">
          {execution.simulated ? <span className="mock-tag">simulated</span> : null}
          <IdChip id={execution.id} label="execution id" />
        </span>
      </div>
      <div className="aa-cell">
        <span className={`aa-served${hasModel ? "" : " is-unknown"}`} title={servedTitle}>
          {servedLabel}
        </span>
      </div>
      <div className="aa-cell is-right" data-label="latency">
        {formatLatency(execution.duration_ms)}
      </div>
      <div className="aa-cell is-right" data-label="cost">
        {formatCost(execution.cost_usd)}
      </div>
      <div className="aa-cell is-right" data-label="evidence" title={evidenceTitle}>
        <Link
          className="aa-jump"
          href={dossierHref}
          aria-label={`${evidence} — open the criterion evidence quotes in the decision dossier`}
        >
          {evidence}
        </Link>
      </div>
      <div className="aa-cell" data-label="verification">
        <Link
          className="aa-jump aa-jump-chip"
          href={dossierHref}
          aria-label={`Verification ${execution.verification_result ?? "not verified"} — open the criterion evidence quotes in the decision dossier`}
          title="Open the criterion evidence quotes in the decision dossier"
        >
          {verification}
        </Link>
      </div>
      <div className="aa-cell is-right aa-cell-time" data-label="started">
        <RelativeTime iso={execution.created_at} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Section
 * ------------------------------------------------------------------ */

export function AgentActivity({
  goalId,
  activity,
  simulated,
}: {
  goalId: string;
  activity: SpaceViewAgentActivity | null;
  simulated: boolean;
}) {
  const executions =
    activity && Array.isArray(activity.executions)
      ? [...activity.executions].sort((a, b) =>
          a.created_at === b.created_at ? b.id.localeCompare(a.id) : b.created_at.localeCompare(a.created_at),
        )
      : [];

  // Flash newly-appearing execution ids (the demo run landing via polling).
  const seenRef = useRef<Set<string> | null>(null);
  const [flashIds, setFlashIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ids = new Set(executions.map((execution) => execution.id));
    const previous = seenRef.current;
    seenRef.current = ids;
    if (previous === null) return; // first render: nothing is "new"
    const fresh = [...ids].filter((id) => !previous.has(id));
    if (fresh.length === 0) return;
    setFlashIds(new Set(fresh));
    const timer = window.setTimeout(() => setFlashIds(new Set()), 2600);
    return () => window.clearTimeout(timer);
  }, [executions]);

  const note = activity?.demo_run_note ?? null;
  const available = activity ? activity.demo_run_available === true : false;
  const shown = executions.slice(0, MAX_SHOWN);
  const hiddenCount = executions.length - shown.length;
  const servedModels = activity?.served_models ?? [];
  const requestedModels = [
    ...new Set(executions.map((execution) => execution.requested_model).filter(Boolean)),
  ];

  return (
    <section className="panel agent-activity" data-testid="agent-activity" aria-labelledby="agent-activity-title">
      <div className="panel-head">
        <div>
          <h2 id="agent-activity-title">Agent activity</h2>
          <span className="ph-sub">
            {simulated
              ? "simulated feed — live on Fireworks Nexus Auto in the deployed demo"
              : "live on Fireworks Nexus Auto"}
          </span>
        </div>
        {simulated ? null : (
          <div className="ph-right">
            <RunAgentButton
              goalId={goalId}
              available={available}
              note={note ?? "Agent activity is not included in this projection yet."}
            />
          </div>
        )}
      </div>
      <div className="panel-body">
        {simulated && note ? (
          <p className="aa-note" data-testid="agent-activity-note">
            {note}
          </p>
        ) : null}

        {executions.length === 0 ? (
          <div className="empty aa-empty">
            <InfoIcon size={18} className="e-icon" />
            <h3>No agent executions yet</h3>
            <p>
              Run the agent to see one appear here. Each row shows the served model, latency, cost,
              evidence anchors and verification result of one execution.
            </p>
          </div>
        ) : (
          <>
            <div className="aa-summary">
              <div className="aa-summary-cell">
                <span className="aa-label">served models</span>
                <div className="aa-model-chips">
                  {servedModels.map((model) => (
                    <span className="model-chip" key={model}>
                      {model}
                    </span>
                  ))}
                </div>
              </div>
              <div className="aa-summary-cell">
                <span className="aa-label">routing</span>
                {requestedModels.length > 0 ? (
                  <p className="aa-routing">
                    requested model: {requestedModels.join(", ")} → routed per call by Nexus Auto
                  </p>
                ) : (
                  <p className="aa-routing">requested model not recorded</p>
                )}
              </div>
              <div className="aa-summary-cell">
                <div className="aa-totals">
                  <div className="aa-total">
                    <span className="aa-total-val">{formatCost(activity?.total_cost_usd ?? null)}</span>
                    <span className="aa-total-label">total spend</span>
                  </div>
                  <div className="aa-total">
                    <span className="aa-total-val">{executions.length}</span>
                    <span className="aa-total-label">
                      {executions.length === 1 ? "execution" : "executions"}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="aa-head-row" aria-hidden="true">
              <span>status</span>
              <span>task</span>
              <span>served model</span>
              <span className="is-right">latency</span>
              <span className="is-right">cost</span>
              <span className="is-right">evidence</span>
              <span>verification</span>
              <span className="is-right">started</span>
            </div>
            <ul className="aa-list">
              {shown.map((execution) => (
                <li key={execution.id}>
                  <ExecutionRow goalId={goalId} execution={execution} flash={flashIds.has(execution.id)} />
                </li>
              ))}
            </ul>
            {hiddenCount > 0 ? (
              <p className="small muted aa-more">
                {hiddenCount} earlier execution{hiddenCount === 1 ? "" : "s"} not shown — the
                projection caps the feed at the 20 most recent.
              </p>
            ) : null}
          </>
        )}
      </div>
      <div className="panel-note">
        costs are provider-reported usage costs · latency is provider-reported duration · nothing is
        auto-accepted: draft versions still need human acceptance · evidence and verification link
        to the criterion evidence quotes in the decision dossier
      </div>
    </section>
  );
}
