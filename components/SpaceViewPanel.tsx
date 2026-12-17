"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { DiagnosisBanner } from "@/components/DiagnosisBanner";
import { MetricCard, finiteOrDash } from "@/components/MetricCard";
import type { MetricCardProps, MetricValueKind } from "@/components/MetricCard";
import { MonoBadge } from "@/components/MonoBadge";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";
import type {
  CoordinationRequestRecord,
  MetricView,
  SourceSpaceRecord,
  SpaceViewProjection,
} from "@/lib/store/types";

/**
 * Space View (SC-15…SC-19, doc 18 §2.3) — the inspectable projection of the
 * durable event ledger.
 *
 * Data flow is unchanged: the server renders the first projection, then this
 * panel polls the existing `GET /api/v1/goals/[goalId]/space-view` route every
 * 2 seconds (no SSE, no new endpoints). Every visual state is derived from that
 * projection — nothing is hardcoded and no number is invented.
 *
 * mode "guest" renders the public read-only surface (doc 18 §7): the full
 * inspectable view first, sign-in action-gates only where an accountable
 * principal would be recorded (acknowledge / respond / upload / accept).
 */

export type SpaceViewTab = "topology" | "trace" | "health";
export type SpaceViewMode = "member" | "guest";

export interface SpaceViewPanelProps {
  goalId: string;
  initial: SpaceViewProjection;
  mode?: SpaceViewMode;
  initialTab?: SpaceViewTab;
}

const POLL_INTERVAL_MS = 2000;

/* ------------------------------------------------------------------------- *
 * Formatting helpers — deterministic (no locale, no timezone) so the server
 * render and the client hydration always agree.
 * ------------------------------------------------------------------------- */

/** UTC clock time, e.g. "13:37:14Z". */
function formatClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return finiteOrDash(iso);
  return `${parsed.toISOString().slice(11, 19)}Z`;
}

/** Durations always carry their unit: "6m 07s", "24m 13s", "1h 02m". */
function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(rest).padStart(2, "0")}s`;
  return `${rest}s`;
}

function earliestClock(records: readonly CoordinationRequestRecord[]): string | null {
  let earliest: string | null = null;
  for (const record of records) {
    if (earliest === null || record.created_at < earliest) earliest = record.created_at;
  }
  return formatClock(earliest);
}

/* ------------------------------------------------------------------------- *
 * Status semantics (doc 18 §1.3) — lifecycle "active" is never shown as healthy.
 * ------------------------------------------------------------------------- */

const LIFECYCLE_TONE: Record<SourceSpaceRecord["lifecycle_status"], StatusTone> = {
  draft: "neutral",
  active: "active",
  paused: "waiting",
  archived: "neutral",
};

const REQUEST_STATE_TONE: Record<CoordinationRequestRecord["state"], StatusTone> = {
  open: "waiting",
  acknowledged: "active",
  in_progress: "active",
  resolved: "ok",
  declined: "failed",
  disputed: "failed",
  canceled: "neutral",
  expired: "neutral",
};

const REQUEST_STATE_LABEL: Record<CoordinationRequestRecord["state"], string> = {
  open: "open — awaiting acknowledgement",
  acknowledged: "acknowledged — awaiting response",
  in_progress: "in progress",
  resolved: "resolved",
  declined: "declined",
  disputed: "disputed",
  canceled: "canceled",
  expired: "expired",
};

const TERMINAL_REQUEST_STATES: ReadonlySet<CoordinationRequestRecord["state"]> = new Set([
  "resolved",
  "declined",
  "canceled",
  "expired",
]);

function isUnresolved(request: CoordinationRequestRecord): boolean {
  return !TERMINAL_REQUEST_STATES.has(request.state);
}

/* ------------------------------------------------------------------------- *
 * Task narrowing. The projection types `topology.tasks` as `unknown[]` (both
 * stores leave it empty until the execution slice lands), so a record only
 * counts when it carries a status string.
 * ------------------------------------------------------------------------- */

const TASK_BLOCKED = new Set(["blocked"]);
const TASK_ACTIVE = new Set(["in_progress", "active", "running"]);
const TASK_DONE = new Set(["completed", "done", "submitted"]);

interface TaskSummary {
  id: string;
  spaceId: string | null;
  status: string;
  key: string | null;
}

function pickString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function readTasks(raw: readonly unknown[]): TaskSummary[] {
  const tasks: TaskSummary[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const status = pickString(record, ["status", "task_status", "state"]);
    if (!status) continue;
    tasks.push({
      id: pickString(record, ["id", "task_id"]) ?? "task",
      spaceId: pickString(record, ["source_space_id", "space_id"]) ?? null,
      status,
      key: pickString(record, ["key", "task_key", "display_id"]),
    });
  }
  return tasks;
}

/* ------------------------------------------------------------------------- *
 * Metric cards (doc 18 §5): every card carries value+denominator, n=, the
 * frozen definition and as-of freshness. The zero-sample and withheld-aggregate
 * rules live in MetricCard itself.
 * ------------------------------------------------------------------------- */

type MetricKey = keyof SpaceViewProjection["metrics"];

interface MetricSpec {
  key: MetricKey;
  metricId: string;
  label: string;
  valueKind: MetricValueKind;
  /** "duration" → value_seconds is seconds; "ratio" → value_seconds is a numerator count. */
  unit: "duration" | "ratio";
  zeroMessage: string;
  denominatorLabel: (denominator: number, criteriaRevision: string) => string;
  sampleNote: (sampleSize: number, denominator: number, criteriaRevision: string) => string;
}

const METRIC_SPECS: readonly MetricSpec[] = [
  {
    key: "acknowledgement_latency",
    metricId: "acknowledgement-latency",
    label: "Acknowledgement latency",
    valueKind: "aggregate",
    unit: "duration",
    zeroMessage: "no acknowledgements yet — nothing to measure",
    denominatorLabel: (denominator) =>
      ` of ${denominator} acknowledged request${denominator === 1 ? "" : "s"}`,
    sampleNote: (sampleSize) => `n=${sampleSize} acknowledged · median of ${sampleSize} requests`,
  },
  {
    key: "blocked_duration",
    metricId: "blocked-duration",
    label: "Blocked duration",
    valueKind: "aggregate",
    unit: "duration",
    zeroMessage: "no blocked task instances yet — nothing to measure",
    denominatorLabel: (denominator) =>
      ` of ${denominator} required-block instance${denominator === 1 ? "" : "s"}`,
    sampleNote: (sampleSize) =>
      `n=${sampleSize} block instances · median of ${sampleSize} · ongoing blocks show elapsed since the block event`,
  },
  {
    key: "evidence_completeness",
    metricId: "evidence-completeness",
    label: "Evidence completeness",
    valueKind: "individual",
    unit: "ratio",
    zeroMessage: "no mandatory criteria mapped yet — nothing to measure",
    denominatorLabel: (denominator, criteriaRevision) =>
      ` of ${denominator} mandatory criteria (rubric ${criteriaRevision})`,
    sampleNote: (sampleSize, _denominator, criteriaRevision) =>
      `n=${sampleSize} criteria (rubric ${criteriaRevision}) · coverage only — not correctness, not acceptance`,
  },
];

function buildMetricCardProps(
  projection: SpaceViewProjection,
  spec: MetricSpec,
): MetricCardProps {
  const metric: MetricView = projection.metrics[spec.key];
  const measured = metric.state === "measured" && metric.value_seconds !== null;
  const value = measured
    ? spec.unit === "duration"
      ? formatDuration(metric.value_seconds ?? Number.NaN)
      : `${metric.value_seconds}/${metric.denominator}`
    : null;
  return {
    metricId: spec.metricId,
    label: spec.label,
    value,
    numerator: measured ? metric.value_seconds : null,
    denominator: metric.denominator,
    denominatorLabel: spec.denominatorLabel(metric.denominator, projection.goal.criteria_revision),
    sampleSize: metric.sample_size,
    sampleNote: spec.sampleNote(
      metric.sample_size,
      metric.denominator,
      projection.goal.criteria_revision,
    ),
    definition: metric.definition,
    freshness: formatClock(metric.freshness),
    cursor: projection.event_cursor,
    valueKind: spec.valueKind,
    zeroMessage: spec.zeroMessage,
  };
}

/* ------------------------------------------------------------------------- *
 * Topology nodes
 * ------------------------------------------------------------------------- */

interface SpaceNode {
  space: SourceSpaceRecord;
  blocked: number;
  active: number;
  done: number;
  total: number;
  incoming: CoordinationRequestRecord[];
  outgoing: CoordinationRequestRecord[];
}

function buildSpaceNodes(
  spaces: readonly SourceSpaceRecord[],
  tasks: readonly TaskSummary[],
  requests: readonly CoordinationRequestRecord[],
): SpaceNode[] {
  return spaces.map((space) => {
    const spaceTasks = tasks.filter((task) => task.spaceId === space.id);
    return {
      space,
      blocked: spaceTasks.filter((task) => TASK_BLOCKED.has(task.status)).length,
      active: spaceTasks.filter((task) => TASK_ACTIVE.has(task.status)).length,
      done: spaceTasks.filter((task) => TASK_DONE.has(task.status)).length,
      total: spaceTasks.length,
      incoming: requests.filter(
        (request) => request.target_space_id === space.id && isUnresolved(request),
      ),
      outgoing: requests.filter(
        (request) => request.requester_space_id === space.id && isUnresolved(request),
      ),
    };
  });
}

function GoalNode({ projection }: { projection: SpaceViewProjection }) {
  const status = projection.goal.status;
  const tone: StatusTone = status === "completed" ? "ok" : status === "draft" ? "neutral" : "active";
  const frozen = status !== "draft";
  return (
    <div className="tnode goal-node">
      <div className="tn-inner">
        <div className="tn-name">
          {projection.goal.title} <span className="mono">{projection.goal.id}</span>
        </div>
        <div className="tn-meta">
          Goal Space · <StatusChip tone={tone}>{status}</StatusChip>
        </div>
        <div className="tn-chips">
          <MonoBadge
            title={
              frozen
                ? "criteria revision is frozen once the goal is activated"
                : "criteria revision while the goal is still a draft"
            }
          >
            rubric {projection.goal.criteria_revision} · {frozen ? "IMMUTABLE" : "draft"}
          </MonoBadge>
        </div>
      </div>
    </div>
  );
}

function SpaceNodeCard({ node }: { node: SpaceNode }) {
  const { space, blocked, active, done, total, incoming, outgoing } = node;
  const className = `tnode${blocked > 0 ? " blocked" : incoming.length > 0 ? " waiting" : ""}`;
  const idle = total === 0 && incoming.length === 0 && outgoing.length === 0;
  return (
    <div className={className}>
      <div className="tn-inner">
        <div className="tn-name">{space.name}</div>
        <div className="tn-meta">
          <span className="mono">{space.id}</span>
        </div>
        <div className="tn-chips">
          <StatusChip tone={LIFECYCLE_TONE[space.lifecycle_status]}>
            lifecycle {space.lifecycle_status}
          </StatusChip>
          {blocked > 0 ? <StatusChip tone="failed">{blocked} blocked</StatusChip> : null}
          {active > 0 ? <StatusChip tone="active">{active} active</StatusChip> : null}
          {done > 0 ? <StatusChip tone="ok">{done} done</StatusChip> : null}
          {incoming.length > 0 ? (
            <StatusChip tone="waiting">
              {incoming.length} incoming request{incoming.length === 1 ? "" : "s"}
            </StatusChip>
          ) : null}
          {outgoing.length > 0 ? (
            <StatusChip tone="active">
              {outgoing.length} outgoing request{outgoing.length === 1 ? "" : "s"}
            </StatusChip>
          ) : null}
          {idle ? <StatusChip tone="neutral">no tasks yet</StatusChip> : null}
        </div>
        <div className="tn-meta">{space.responsibility_statement}</div>
      </div>
    </div>
  );
}

function TopoList({
  projection,
  nodes,
}: {
  projection: SpaceViewProjection;
  nodes: readonly SpaceNode[];
}) {
  return (
    <div className="topo-list">
      <div className="small muted">
        List representation of the same topology — the card row is never the only access path (doc
        10 §6).
      </div>
      <div className="tl-row">
        <b>Goal Space</b> — {projection.goal.title}{" "}
        <span className="mono">{projection.goal.id}</span> · {projection.goal.status} · rubric{" "}
        <span className="mono">{projection.goal.criteria_revision}</span>
      </div>
      {nodes.map(({ space, blocked, incoming, outgoing, total }) => (
        <div className="tl-row" key={space.id}>
          <b>{space.name}</b> <span className="mono">{space.id}</span> · lifecycle{" "}
          {space.lifecycle_status} · {total === 0 ? "no tasks yet" : `${total} tasks`}
          {blocked > 0 ? ` · ${blocked} blocked` : ""}
          {incoming.length > 0 ? (
            <div className="small">
              ↳ incoming request <span className="mono">{incoming[0]?.id ?? "—"}</span> ·{" "}
              {incoming[0]?.state ?? "—"}
            </div>
          ) : null}
          {outgoing.length > 0 ? (
            <div className="small">
              ↳ outgoing request <span className="mono">{outgoing[0]?.id ?? "—"}</span> ·{" "}
              {outgoing[0]?.state ?? "—"}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------------- *
 * Diagnosis (SC-15, doc 05 §6): rule-based, names the cause and the affected
 * objects, and never fabricates an ETA.
 * ------------------------------------------------------------------------- */

function buildDiagnosis(
  projection: SpaceViewProjection,
  tasks: readonly TaskSummary[],
): ReactNode | null {
  const requests = projection.coordination.requests;
  const blocked = tasks.filter((task) => TASK_BLOCKED.has(task.status));
  const open = requests.filter((request) => request.state === "open");
  const inFlight = requests.filter(
    (request) => request.state === "acknowledged" || request.state === "in_progress",
  );
  const unresolved = requests.filter(isUnresolved);
  const cursorLabel = `last event cursor ${projection.event_cursor ?? "none"}`;

  const firstBlocked = blocked[0];
  if (firstBlocked) {
    const since = earliestClock(open.length > 0 ? open : unresolved);
    const meta = [
      since ? `blocked since ${since}` : null,
      cursorLabel,
      "no ETA fabricated (doc 05 §6)",
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <DiagnosisBanner
        tone="waiting"
        glyph="◆"
        severity="BLOCKED — coordination failure detected"
        meta={meta}
        action="Recommended: ask the owning space to provide the missing input or record an explicit evidence gap."
      >
        <b>
          {blocked.length} required task{blocked.length === 1 ? " is" : "s are"} blocked
        </b>{" "}
        by an unresolved dependency:{" "}
        {blocked.map((task) => task.key ?? task.id).join(", ")}. An acknowledgement does not satisfy
        the dependency — the block clears only when the required input is supplied.
      </DiagnosisBanner>
    );
  }

  const firstOpen = open[0];
  if (firstOpen) {
    const since = earliestClock(open);
    return (
      <DiagnosisBanner
        tone="waiting"
        glyph="◆"
        severity="WAITING — request awaiting acknowledgement"
        meta={[since ? `requested since ${since}` : null, cursorLabel].filter(Boolean).join(" · ")}
        action="Recommended: the target space acknowledges, then responds with the required output."
      >
        <b>
          {open.length} coordination request{open.length === 1 ? " is" : "s are"} still open
        </b>{" "}
        — {open.map((request) => request.id).join(", ")}. Viewing this page is not acknowledgement;
        the state only advances on a recorded command.
      </DiagnosisBanner>
    );
  }

  const firstInFlight = inFlight[0];
  if (firstInFlight) {
    const since = earliestClock(inFlight);
    return (
      <DiagnosisBanner
        tone="waiting"
        glyph="◆"
        severity="WAITING — coordination in progress"
        meta={[since ? `since ${since}` : null, cursorLabel].filter(Boolean).join(" · ")}
        action="Recommended: the target space supplies the required output, then a human resolves the request."
      >
        <b>
          {inFlight.length} request{inFlight.length === 1 ? " is" : "s are"} acknowledged but not
          resolved
        </b>{" "}
        — {inFlight.map((request) => request.id).join(", ")}. Acknowledgement is not resolution.
      </DiagnosisBanner>
    );
  }

  const firstUnresolved = unresolved[0];
  if (firstUnresolved) {
    return (
      <DiagnosisBanner
        tone="waiting"
        glyph="◆"
        severity="WAITING — unresolved coordination"
        meta={cursorLabel}
        action="Recommended: review the request state on this page; the projection is authoritative."
      >
        <b>
          {unresolved.length} request{unresolved.length === 1 ? " is" : "s are"} unresolved
        </b>{" "}
        — {unresolved.map((request) => `${request.id} (${request.state})`).join(", ")}.
      </DiagnosisBanner>
    );
  }

  if (requests.length > 0) {
    return (
      <DiagnosisBanner
        tone="resolved"
        glyph="●"
        severity="RESOLVED — no open blockers"
        meta={`as of ${formatClock(projection.generated_at) ?? "—"} · ${cursorLabel}`}
        action="Next: check the evidence-completeness metric, then a human acceptance decision."
      >
        <b>No required task is blocked and no coordination request is unresolved.</b> Every
        request on this Goal Space has reached a terminal state.
      </DiagnosisBanner>
    );
  }

  return null;
}

/* ------------------------------------------------------------------------- *
 * Guest-first identity (SC-65…SC-67, doc 18 §7)
 * ------------------------------------------------------------------------- */

function SignInGate({
  action,
  onSignIn,
}: {
  action: string;
  onSignIn: (action: string) => void;
}) {
  return (
    <button type="button" className="btn warn small" onClick={() => onSignIn(action)}>
      Sign in to {action}
    </button>
  );
}

function SignInModal({ action, onClose }: { action: string; onClose: () => void }) {
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="signin-title">
      <div className="modal">
        <div className="m-head">
          <b id="signin-title">Sign in to {action}</b>
        </div>
        <div className="m-body">
          <p>
            Requests, uploads and acceptance decisions record <b>who</b> did them. Identity is
            needed for this action because the record must name an accountable principal — not to
            gate the read-only surface, which stays fully inspectable.
          </p>
          <p className="small muted">
            Authentication is a stub in this scaffold (<code>lib/auth.ts</code>): no session
            verification is wired, so this action cannot be completed here yet. Nothing was
            changed.
          </p>
        </div>
        <div className="m-foot">
          <button type="button" className="btn quiet small" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- *
 * Panel
 * ------------------------------------------------------------------------- */

export function SpaceViewPanel({
  goalId,
  initial,
  mode = "member",
  initialTab = "topology",
}: SpaceViewPanelProps) {
  const [projection, setProjection] = useState<SpaceViewProjection>(initial);
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [tab, setTab] = useState<SpaceViewTab>(initialTab);
  const [signInAction, setSignInAction] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/v1/goals/${goalId}/space-view`, { cache: "no-store" });
      if (!response.ok) {
        setError(`HTTP ${response.status}`);
        return;
      }
      const data = (await response.json()) as SpaceViewProjection;
      setProjection(data);
      setLastRefreshed(new Date().toISOString());
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "request failed");
    }
  }, [goalId]);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      void refresh();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [paused, refresh]);

  const tasks = useMemo(() => readTasks(projection.topology.tasks), [projection.topology.tasks]);
  const spaces = projection.topology.source_spaces;
  const requests = projection.coordination.requests;
  const nodes = useMemo(() => buildSpaceNodes(spaces, tasks, requests), [spaces, tasks, requests]);
  const diagnosis = useMemo(() => buildDiagnosis(projection, tasks), [projection, tasks]);

  const openRequests = requests.filter((request) => request.state === "open");
  const unresolvedRequests = requests.filter(isUnresolved);
  const resolvedRequests = requests.filter((request) => request.state === "resolved");
  const blockedTasks = tasks.filter((task) => TASK_BLOCKED.has(task.status));
  const guest = mode === "guest";

  return (
    <div>
      {projection.simulated && !guest ? (
        <p className="panel-note" data-testid="mock-notice">
          {projection.note}
        </p>
      ) : null}

      {guest ? (
        <div className="guest-banner" data-testid="guest-notice">
          PUBLIC, READ-ONLY — value before identity: topology, coordination and metrics are fully
          inspectable without an account. Sign in only to act (doc 18 §7).
        </div>
      ) : null}

      {diagnosis}

      <div className="small muted">
        Backend: <span className="badge">{projection.backend}</span> Event cursor:{" "}
        <MonoBadge variant="cursor">{projection.event_cursor ?? "none"}</MonoBadge> Last refreshed:{" "}
        <span className="mono">{formatClock(lastRefreshed) ?? "initial server render"}</span>{" "}
        <button type="button" className="btn quiet small" onClick={() => setPaused((v) => !v)}>
          {paused ? "Resume polling" : "Pause polling"}
        </button>
      </div>

      {error ? (
        <div className="error-box" role="alert">
          <div className="eb-code">PROJECTION_UNAVAILABLE · {error}</div>
          <div className="eb-msg">
            The projection could not be refreshed; the last good projection is still shown (cursor{" "}
            <code>{projection.event_cursor ?? "none"}</code>). Polling continues every 2s. Durable
            catch-up endpoint:{" "}
            <code>GET /api/v1/goals/{goalId}/events?after={projection.event_cursor ?? 0}</code>.
          </div>
        </div>
      ) : null}

      <div className="tabs" role="tablist" aria-label="Space View sections">
        {(
          [
            ["topology", "Topology"],
            ["trace", "Trace"],
            ["health", "Health"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`tab${tab === key ? " on" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "topology" ? (
        <>
          {spaces.length === 0 ? (
            <>
              <div className="topo-wrap">
                <div className="topo-goal">
                  <GoalNode projection={projection} />
                </div>
              </div>
              <div className="panel">
                <div className="empty">
                  <div className="e-glyph" aria-hidden="true">
                    ◇
                  </div>
                  <h3>No Source Spaces yet</h3>
                  <p>
                    Source Spaces are bounded, mandated workstreams created by the goal owner once
                    the Goal Space exists. Each carries a responsibility statement, members and an
                    explicit mandate; this surface fills in from the projection as they are
                    provisioned.
                  </p>
                  <Link className="btn primary small" href={`/goals/${goalId}`}>
                    Back to the Goal Space
                  </Link>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="topo-wrap">
                <div className="topo-goal">
                  <GoalNode projection={projection} />
                </div>
                <div className="topo-row">
                  {nodes.map((node) => (
                    <SpaceNodeCard key={node.space.id} node={node} />
                  ))}
                </div>
              </div>
              <TopoList projection={projection} nodes={nodes} />
            </>
          )}

          <section className="panel">
            <div className="panel-head">
              <h2>Coordination requests</h2>
              <span className="ph-sub">
                {requests.length} recorded · request state is authoritative from the projection
              </span>
            </div>
            <div className="panel-body">
              {requests.length === 0 ? (
                <div className="empty">
                  <div className="e-glyph" aria-hidden="true">
                    ◇
                  </div>
                  <h3>No coordination requests yet</h3>
                  <p>
                    A coordination request is a typed, attributable ask from one Source Space to
                    another — input required, review requested, dependency blocking. It appears
                    here the moment a space raises one. Viewing this page is not acknowledgement,
                    and acknowledgement is not resolution.
                  </p>
                  <Link className="btn quiet small" href={`/goals/${goalId}/events`}>
                    Open the event ledger
                  </Link>
                </div>
              ) : (
                requests.map((request) => (
                  <RequestCard
                    key={request.id}
                    request={request}
                    goalId={goalId}
                    guest={guest}
                    onSignIn={setSignInAction}
                  />
                ))
              )}
            </div>
            <div className="panel-note">
              criteria are evaluation criteria, not automatic certifications · no ETA is fabricated
              (doc 05 §6)
            </div>
          </section>

          {guest ? (
            <section className="panel">
              <div className="panel-head">
                <h2>Actions</h2>
                <span className="ph-sub">guests get sign-in gates, never dead buttons (SC-67)</span>
              </div>
              <div className="panel-body">
                <div className="btn-row">
                  <SignInGate action="upload a supporting document" onSignIn={setSignInAction} />
                  <SignInGate action="accept a version" onSignIn={setSignInAction} />
                </div>
                <p className="small muted">
                  Requests, uploads and acceptance decisions record <b>who</b> did them — that is
                  the only reason identity is needed here.
                </p>
              </div>
              <div className="panel-note">
                everything else on this page is readable without an account
              </div>
            </section>
          ) : (
            <p className="small muted">
              Commands (acknowledge / respond / upload / accept) are not exposed on this projection
              yet — the read-only projection is the only surface wired in this scaffold.
            </p>
          )}
        </>
      ) : null}

      {tab === "trace" ? (
        <section className="panel">
          <div className="panel-head">
            <h2>Trace</h2>
            <span className="ph-sub">causal chain per coordination request</span>
          </div>
          <div className="panel-body">
            {requests.length === 0 ? (
              <div className="empty">
                <div className="e-glyph" aria-hidden="true">
                  ◇
                </div>
                <h3>No traces yet</h3>
                <p>
                  A trace is the causal chain of one request: created → acknowledged → responded →
                  resolved, with the events, actors and elapsed times between them. A trace id
                  appears here as soon as a Source Space raises a request.
                </p>
              </div>
            ) : (
              <div className="tbl-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Trace</th>
                      <th>Request</th>
                      <th>State</th>
                      <th>Ledger</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((request) => (
                      <tr key={request.id}>
                        <td>
                          <span className="mono">{request.trace_id}</span>
                        </td>
                        <td>
                          {request.title}
                          <br />
                          <span className="mono">{request.id}</span>
                        </td>
                        <td>
                          <StatusChip tone={REQUEST_STATE_TONE[request.state]}>
                            {REQUEST_STATE_LABEL[request.state]}
                          </StatusChip>
                        </td>
                        <td>
                          <Link href={`/goals/${goalId}/events`}>open the event ledger</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="panel-note">
            the standalone trace view is not built in this scaffold — the durable event ledger
            carries the same events with seq, type and time
          </div>
        </section>
      ) : null}

      {tab === "health" ? (
        <>
          <div className="stats-row">
            {METRIC_SPECS.map((spec) => (
              <MetricCard key={spec.key} {...buildMetricCardProps(projection, spec)} />
            ))}
          </div>
          <section className="panel">
            <div className="panel-head">
              <h2>Health signals — exact definitions with caveats (doc 05 §5C)</h2>
            </div>
            <div className="panel-body">
              <div className="tbl-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Health signal</th>
                      <th>Value (with denominator)</th>
                      <th>Caveat</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Open requests</td>
                      <td>
                        {openRequests.length} of {requests.length} created
                      </td>
                      <td className="small muted">count, not a quality score</td>
                    </tr>
                    <tr>
                      <td>Required blocked tasks</td>
                      <td>
                        {blockedTasks.length} of {tasks.length} tasks
                      </td>
                      <td className="small muted">
                        recomputed from dependency state
                        {tasks.length === 0
                          ? " · tasks are not exposed in this projection yet"
                          : ""}
                      </td>
                    </tr>
                    <tr>
                      <td>Resolved requests</td>
                      <td>
                        {resolvedRequests.length} of {requests.length} created
                        {unresolvedRequests.length > 0
                          ? ` · ${unresolvedRequests.length} unresolved`
                          : ""}
                      </td>
                      <td className="small muted">
                        unresolved requests are never averaged in as zero
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            <div className="panel-note">
              no aggregate health or productivity score in the MVP — by frozen decision
              (product-definitions §6, doc 05 §5C) · verification outcomes and artifact rework
              arrive with the contributions projection
            </div>
          </section>
        </>
      ) : null}

      {signInAction ? (
        <SignInModal action={signInAction} onClose={() => setSignInAction(null)} />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------------- *
 * Request card (SC-30 subset: identity, state, route, trace link, gates)
 * ------------------------------------------------------------------------- */

function RequestCard({
  request,
  goalId,
  guest,
  onSignIn,
}: {
  request: CoordinationRequestRecord;
  goalId: string;
  guest: boolean;
  onSignIn: (action: string) => void;
}) {
  const tone = REQUEST_STATE_TONE[request.state];
  const unresolved = isUnresolved(request);
  return (
    <article className="req-card">
      <div className="req-head">
        <span className="req-title">{request.title}</span>
        <StatusChip tone={tone}>{REQUEST_STATE_LABEL[request.state]}</StatusChip>
        <MonoBadge title="request type">{request.request_type}</MonoBadge>
      </div>
      <div className="req-route">
        <span className="mono">{request.requester_space_id}</span> →{" "}
        <span className="mono">{request.target_space_id}</span> · request{" "}
        <span className="mono">{request.id}</span>
      </div>
      <div className="req-meta">
        <span>opened {formatClock(request.created_at) ?? "—"}</span>
        <span>updated {formatClock(request.updated_at) ?? "—"}</span>
        <span>due: none set</span>
        <span>
          trace{" "}
          <Link href={`/goals/${goalId}/events`}>
            <span className="mono">{request.trace_id}</span>
          </Link>
        </span>
      </div>
      {request.description ? <p className="small muted">{request.description}</p> : null}
      {guest && unresolved ? (
        <div className="req-actions">
          <span className="small muted">This request records who acts on it:</span>
          {request.state === "open" ? (
            <SignInGate action="acknowledge" onSignIn={onSignIn} />
          ) : null}
          {request.state === "acknowledged" || request.state === "in_progress" ? (
            <SignInGate action="respond" onSignIn={onSignIn} />
          ) : null}
          {request.state !== "open" ? <SignInGate action="resolve" onSignIn={onSignIn} /> : null}
        </div>
      ) : null}
    </article>
  );
}
