import { IdChip } from "@/components/IdChip";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";

/**
 * Topology diagram (doc 18 redesign): a real graph, not a card row.
 *
 *   Goal Space node on top → containment edges → Source Space nodes in a row
 *   (grid at >4 spaces) → task cards inside their space → coordination
 *   requests as labelled, directed arrows between spaces → dependencies as
 *   dashed/solid curved edges routed under the row.
 *
 * Layout is computed deterministically from the data (fixed node widths and
 * fixed-height clamped text), so the HTML nodes and the SVG edge overlay share
 * exact coordinates without client-side measuring. Edges are drawn *under* the
 * nodes; small dots inside task cards mark dependency endpoints. A legend maps
 * every colour and glyph used.
 *
 * Narrowed input types: the projection types topology.tasks/dependencies as
 * unknown[]; SpaceViewPanel narrows and maps them into these shapes. Anything
 * that does not carry the expected fields is skipped, never guessed.
 */

export interface TopoTask {
  id: string;
  title: string;
  status: string;
}

export interface TopoSpace {
  id: string;
  name: string;
  lifecycle: string;
  tasks: TopoTask[];
}

export interface TopoRequest {
  id: string;
  title: string;
  type: string;
  state: string;
  requesterSpaceId: string;
  targetSpaceId: string;
}

export interface TopoDependency {
  id: string;
  dependentTaskId: string;
  prerequisiteType: string;
  prerequisiteId: string;
  state: string;
  kind: string;
}

export interface TopologyData {
  goal: { id: string; title: string; status: string; criteriaRevision: string };
  spaces: TopoSpace[];
  requests: TopoRequest[];
  dependencies: TopoDependency[];
}

/* ------------------------------------------------------------------ *
 * Status semantics (one vocabulary, shared with StatusChip)
 * ------------------------------------------------------------------ */

const TASK_TONE: Record<string, StatusTone> = {
  blocked: "failed",
  in_progress: "active",
  active: "active",
  running: "active",
  completed: "ok",
  done: "ok",
  submitted: "waiting",
};

function taskTone(status: string): StatusTone {
  return TASK_TONE[status] ?? "neutral";
}

type EdgeKind = "waiting" | "active" | "ok" | "failed" | "neutral";

function requestEdgeKind(state: string): EdgeKind {
  if (state === "open") return "waiting";
  if (state === "acknowledged" || state === "in_progress") return "active";
  if (state === "resolved") return "ok";
  if (state === "declined" || state === "disputed") return "failed";
  return "neutral";
}

type DepEdgeKind = "pending" | "blocked" | "satisfied" | "waived";

function dependencyEdgeKind(state: string, dependentTaskBlocked: boolean): DepEdgeKind {
  if (state === "satisfied") return "satisfied";
  if (state === "waived") return "waived";
  if (state === "failed") return "blocked";
  return dependentTaskBlocked ? "blocked" : "pending";
}

/* ------------------------------------------------------------------ *
 * Geometry
 * ------------------------------------------------------------------ */

const PAD = 24;
const GOAL_W = 380;
const GOAL_H = 124;
const NODE_W = 240;
const NODE_PAD = 12;
const NODE_HEAD_H = 88; // name (18) + gap (4) + id chip (20) + gap (6) + lifecycle chip (20) + pad top (12) + tail (8)
const TASK_H = 56;
const TASK_GAP = 10;
const NO_TASK_H = 30;
const COL_GAP = 40;
const CONTAIN_GAP = 84; // goal bottom → first row top
const REQ_ZONE = 170; // request arcs + labels below a row (room for stacked 2-line labels)
const REQ_DIP = 36;
const REQ_STEP = 34; // vertical lane step — one lane holds a 2-line label without touching the next
const DEP_EXTRA = 40; // dependency bus depth below the request zone
const LABEL_MAX = 26;

function nodeHeight(taskCount: number): number {
  const body =
    taskCount === 0
      ? NO_TASK_H
      : taskCount * (TASK_H + TASK_GAP) - TASK_GAP + 8;
  return NODE_PAD + NODE_HEAD_H + body + NODE_PAD;
}

interface PlacedSpace {
  space: TopoSpace;
  x: number;
  y: number;
  w: number;
  h: number;
  rowBottom: number;
}

interface DrawnRequest {
  request: TopoRequest;
  kind: EdgeKind;
  path: string;
  labelX: number;
  labelY: number;
  label: string;
  stateLabel: string;
}

interface DrawnDependency {
  dependency: TopoDependency;
  kind: DepEdgeKind;
  path: string;
  /** Pill label for prerequisites that are not tasks or requests. */
  pill?: { x: number; y: number; text: string };
  /** Short "blocks/pending/satisfied …" caption pinned to the edge's midpoint. */
  label?: { x: number; y: number; text: string };
}

interface Layout {
  width: number;
  height: number;
  goal: { x: number; y: number; w: number; h: number };
  placed: PlacedSpace[];
  containPaths: string[];
  requests: DrawnRequest[];
  dependencies: DrawnDependency[];
  /** task id → strongest dependency edge kind it participates in */
  taskDots: Map<string, DepEdgeKind>;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function layout(data: TopologyData): Layout {
  const spaces = data.spaces;
  const count = spaces.length;
  const cols = Math.min(4, Math.max(1, count));
  const rows = Math.ceil(count / cols) || 1;

  const gridWidth = PAD * 2 + cols * NODE_W + (cols - 1) * COL_GAP;
  const width = Math.max(gridWidth, GOAL_W + PAD * 2, 640);

  const goal = { x: (width - GOAL_W) / 2, y: PAD, w: GOAL_W, h: GOAL_H };

  const rowHeights: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    let max = 0;
    for (let c = 0; c < cols; c += 1) {
      const index = r * cols + c;
      if (index >= count) break;
      max = Math.max(max, nodeHeight(spaces[index]?.tasks.length ?? 0));
    }
    rowHeights.push(max);
  }
  const rowTops: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    const previous = r > 0 ? (rowTops[r - 1] ?? 0) : 0;
    const previousHeight = r > 0 ? (rowHeights[r - 1] ?? 0) : 0;
    rowTops.push(
      r === 0 ? PAD + GOAL_H + CONTAIN_GAP : previous + previousHeight + REQ_ZONE,
    );
  }

  const placed: PlacedSpace[] = spaces.map((space, index) => {
    const row = Math.floor(index / cols);
    const col = index % cols;
    const x = PAD + (width - gridWidth) / 2 + col * (NODE_W + COL_GAP);
    const h = nodeHeight(space.tasks.length);
    const y = (rowTops[row] ?? PAD + GOAL_H + CONTAIN_GAP) + ((rowHeights[row] ?? h) - h) / 2;
    return { space, x, y, w: NODE_W, h, rowBottom: (rowTops[row] ?? 0) + (rowHeights[row] ?? h) };
  });

  const byId = new Map(placed.map((p) => [p.space.id, p]));

  // Containment edges: goal bottom center → each space top center.
  const containPaths = placed.map((p) => {
    const sx = goal.x + goal.w / 2;
    const sy = goal.y + goal.h;
    const tx = p.x + p.w / 2;
    const ty = p.y;
    const midY = sy + (ty - sy) * 0.5;
    return `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`;
  });

  // Request arcs between space bottoms, dipping into the lane below the
  // lower endpoint's row. Shared lanes stack with a small step.
  const laneCount = new Map<number, number>();
  const requests: DrawnRequest[] = [];
  for (const request of data.requests) {
    const from = byId.get(request.requesterSpaceId);
    const to = byId.get(request.targetSpaceId);
    if (!from || !to) continue;
    const ax = from.x + from.w / 2;
    const ay = from.y + from.h;
    const bx = to.x + to.w / 2;
    const by = to.y + to.h;
    const lowerRowBottom = Math.max(
      from.rowBottom,
      to.rowBottom,
    );
    const laneIndex = laneCount.get(lowerRowBottom) ?? 0;
    laneCount.set(lowerRowBottom, laneIndex + 1);
    const dipY = lowerRowBottom + REQ_DIP + laneIndex * REQ_STEP;
    const path = `M ${ax} ${ay} C ${ax} ${dipY}, ${bx} ${dipY}, ${bx} ${by}`;
    const labelX = Math.min(Math.max((ax + bx) / 2, PAD + 110), width - PAD - 110);
    requests.push({
      request,
      kind: requestEdgeKind(request.state),
      path,
      labelX,
      labelY: dipY + 14,
      label: truncate(request.title, LABEL_MAX),
      stateLabel: `${request.state} · ${request.type}`,
    });
  }

  // Dependency bus below everything; prerequisite pills for non-task/request
  // prerequisites (artifact_version, acceptance_decision).
  const deepestRequest = requests.reduce((acc, r) => Math.max(acc, r.labelY + 18), 0);
  const deepestRow = placed.reduce((acc, p) => Math.max(acc, p.rowBottom), 0);
  const depY = Math.max(deepestRequest, deepestRow + REQ_DIP) + DEP_EXTRA;
  const hasPills = data.dependencies.some(
    (d) => d.prerequisiteType !== "task" && d.prerequisiteType !== "coordination_request",
  );
  const height = Math.max(depY + (hasPills ? 46 : 26), deepestRow + PAD + 12);

  const taskAnchor = (taskId: string): { x: number; y: number } | null => {
    for (const p of placed) {
      const index = p.space.tasks.findIndex((t) => t.id === taskId);
      if (index === -1) continue;
      const top = p.y + NODE_PAD + NODE_HEAD_H + index * (TASK_H + TASK_GAP);
      return { x: p.x + p.w / 2, y: top + TASK_H };
    }
    return null;
  };

  const taskDots = new Map<string, DepEdgeKind>();
  const rank: Record<DepEdgeKind, number> = { blocked: 0, pending: 1, satisfied: 2, waived: 3 };
  const markDot = (taskId: string, kind: DepEdgeKind): void => {
    const existing = taskDots.get(taskId);
    if (existing === undefined || rank[kind] < rank[existing]) taskDots.set(taskId, kind);
  };

  const dependencies: DrawnDependency[] = [];
  let pillIndex = 0;
  for (const dependency of data.dependencies) {
    const dependent = taskAnchor(dependency.dependentTaskId);
    if (!dependent) continue;
    const dependentTask = data.spaces
      .flatMap((s) => s.tasks)
      .find((t) => t.id === dependency.dependentTaskId);
    const kind = dependencyEdgeKind(dependency.state, dependentTask?.status === "blocked");
    markDot(dependency.dependentTaskId, kind);

    if (dependency.prerequisiteType === "coordination_request") {
      const arc = requests.find((r) => r.request.id === dependency.prerequisiteId);
      if (!arc) continue;
      const apexX = arc.labelX;
      const apexY = arc.labelY + 22; // start below the arc's two label lines
      const controlX = (apexX + dependent.x) / 2;
      const path = `M ${apexX} ${apexY} Q ${controlX} ${depY}, ${dependent.x} ${dependent.y}`;
      dependencies.push({
        dependency,
        kind,
        path,
        label: {
          x: (apexX + dependent.x) / 2,
          y: depY - 10,
          text: `${kind === "blocked" ? "blocks" : kind} · ${truncate(dependentTask?.title ?? "task", 18)}`,
        },
      });
      continue;
    }

    if (dependency.prerequisiteType === "task") {
      const prerequisite = taskAnchor(dependency.prerequisiteId);
      if (!prerequisite) continue;
      markDot(dependency.prerequisiteId, kind);
      const path = `M ${prerequisite.x} ${prerequisite.y} C ${prerequisite.x} ${depY}, ${dependent.x} ${depY}, ${dependent.x} ${dependent.y}`;
      dependencies.push({
        dependency,
        kind,
        path,
        label: {
          x: (prerequisite.x + dependent.x) / 2,
          y: depY - 10,
          text: `${kind === "blocked" ? "blocks" : kind} · ${truncate(dependentTask?.title ?? "task", 18)}`,
        },
      });
      continue;
    }

    // artifact_version / acceptance_decision — a labelled pill in the bus.
    const pill = {
      x: PAD + 30 + pillIndex * 230,
      y: depY + 8,
      text: `${dependency.prerequisiteType} ${truncate(dependency.prerequisiteId, 13)}`,
    };
    pillIndex += 1;
    const pillAnchor = { x: pill.x + 70, y: pill.y };
    const path = `M ${pillAnchor.x} ${pillAnchor.y} C ${pillAnchor.x} ${depY}, ${dependent.x} ${depY}, ${dependent.x} ${dependent.y}`;
    dependencies.push({ dependency, kind, path, pill });
  }

  return { width, height, goal, placed, containPaths, requests, dependencies, taskDots };
}

/* ------------------------------------------------------------------ *
 * SVG plumbing
 * ------------------------------------------------------------------ */

const MARKERS: ReadonlyArray<{ id: string; kind: EdgeKind | DepEdgeKind }> = [
  { id: "arr-waiting", kind: "waiting" },
  { id: "arr-active", kind: "active" },
  { id: "arr-ok", kind: "ok" },
  { id: "arr-failed", kind: "failed" },
  { id: "arr-neutral", kind: "neutral" },
  { id: "arr-dep-pending", kind: "pending" },
  { id: "arr-dep-blocked", kind: "blocked" },
  { id: "arr-dep-satisfied", kind: "satisfied" },
  { id: "arr-dep-waived", kind: "waived" },
];

/* ------------------------------------------------------------------ *
 * Nodes (HTML, absolutely positioned over the SVG edge layer)
 * ------------------------------------------------------------------ */

const DOT_CLASS: Record<DepEdgeKind, string> = {
  pending: "pending",
  blocked: "blocked",
  satisfied: "satisfied",
  waived: "waived",
};

function TaskCard({
  task,
  dot,
}: {
  task: TopoTask;
  dot?: DepEdgeKind;
}) {
  const tone = taskTone(task.status);
  return (
    <div className={`dtask tone-${tone}`} title={`${task.title} — task ${task.id} (${task.status})`}>
      <div className="dtask-main">
        <StatusChip tone={tone}>{task.status}</StatusChip>
        <span className="dtask-title">{task.title}</span>
      </div>
      <div className="dtask-meta">
        <IdChip id={task.id} label="task id" />
        {dot ? <span className={`task-dep-dot ${DOT_CLASS[dot]}`} aria-hidden="true" /> : null}
      </div>
    </div>
  );
}

function SpaceNode({ placed }: { placed: PlacedSpace }) {
  const { space, x, y, w, h } = placed;
  const blocked = space.tasks.some((task) => task.status === "blocked");
  const className = `dnode dnode-space${blocked ? " blocked" : ""}`;
  return (
    <div className={className} style={{ left: x, top: y, width: w, height: h }}>
      <div className="dn-name" title={space.name}>
        {space.name}
      </div>
      <div className="dn-idrow">
        <IdChip id={space.id} label="space id" />
      </div>
      <div className="dn-lifecycle">
        <StatusChip tone={space.lifecycle === "active" ? "active" : space.lifecycle === "paused" ? "waiting" : "neutral"}>
          lifecycle {space.lifecycle}
        </StatusChip>
        {space.tasks.length === 0 ? <span className="dn-notasks">no tasks yet</span> : null}
      </div>
      <div className="dn-tasks">
        {space.tasks.map((task) => (
          <TaskCard key={task.id} task={task} />
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Legend
 * ------------------------------------------------------------------ */

function Legend() {
  return (
    <div className="topo-legend" aria-label="Topology legend">
      <div className="legend-group">
        <span className="legend-title">nodes</span>
        <span className="legend-item">
          <span className="swatch swatch-goal" aria-hidden="true" /> Goal space
        </span>
        <span className="legend-item">
          <span className="swatch swatch-space" aria-hidden="true" /> Source space (tasks inside)
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line contain" aria-hidden="true" /> contains
        </span>
      </div>
      <div className="legend-group">
        <span className="legend-title">requests</span>
        <span className="legend-item">
          <span className="swatch swatch-line waiting dashed" aria-hidden="true" /> open
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line active" aria-hidden="true" /> acknowledged / in
          progress
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line ok" aria-hidden="true" /> resolved
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line failed" aria-hidden="true" /> declined / disputed
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line neutral" aria-hidden="true" /> canceled / expired
        </span>
        <span className="legend-item legend-note">arrow points from requester to target</span>
      </div>
      <div className="legend-group">
        <span className="legend-title">dependencies</span>
        <span className="legend-item">
          <span className="swatch swatch-line dep-pending dashed" aria-hidden="true" /> pending
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line dep-blocked dashed" aria-hidden="true" /> blocking a
          task
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line dep-satisfied" aria-hidden="true" /> satisfied
        </span>
        <span className="legend-item">
          <span className="swatch swatch-line dep-waived" aria-hidden="true" /> waived
        </span>
        <span className="legend-item legend-note">
          dot inside a task card = dependency endpoint
        </span>
      </div>
      <div className="legend-group">
        <span className="legend-title">status lights</span>
        <span className="legend-item">
          <span className="light is-neutral" aria-hidden="true" /> draft / idle
        </span>
        <span className="legend-item">
          <span className="light is-active" aria-hidden="true" /> in progress
        </span>
        <span className="legend-item">
          <span className="light is-waiting" aria-hidden="true" /> waiting / needs input
        </span>
        <span className="legend-item">
          <span className="light is-failed" aria-hidden="true" /> failed / blocked
        </span>
        <span className="legend-item">
          <span className="light is-ok" aria-hidden="true" /> done / resolved
        </span>
        <span className="legend-item">
          <span className="light is-active pulse" aria-hidden="true" /> running now
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Diagram
 * ------------------------------------------------------------------ */

export function TopologyDiagram({ data }: { data: TopologyData }) {
  const view = layout(data);
  const statusTone: StatusTone =
    data.goal.status === "completed"
      ? "ok"
      : data.goal.status === "draft"
        ? "neutral"
        : "active";

  return (
    <div className="topo-diagram" data-testid="topology-diagram">
      <div className="topo-scroll">
        <div className="topo-canvas" style={{ width: view.width, height: view.height }}>
          <svg
            className="topo-svg"
            width={view.width}
            height={view.height}
            viewBox={`0 0 ${view.width} ${view.height}`}
            aria-hidden="true"
          >
            <defs>
              {MARKERS.map(({ id, kind }) => (
                <marker
                  key={id}
                  id={id}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 9 5 L 0 9 z" className={`mk mk-${kind}`} />
                </marker>
              ))}
            </defs>

            {view.containPaths.map((path, index) => (
              <path key={`contain-${index}`} className="edge-contain" d={path} />
            ))}

            {view.requests.map((drawn) => (
              <g key={drawn.request.id}>
                <path
                  className={`edge-req-${drawn.kind}`}
                  d={drawn.path}
                  markerEnd={`url(#arr-${drawn.kind})`}
                />
                <text
                  className={`edge-label req-${drawn.kind}`}
                  x={drawn.labelX}
                  y={drawn.labelY}
                  textAnchor="middle"
                >
                  {drawn.label}
                </text>
                <text
                  className="edge-label edge-label-sub"
                  x={drawn.labelX}
                  y={drawn.labelY + 13}
                  textAnchor="middle"
                >
                  {drawn.stateLabel}
                </text>
              </g>
            ))}

            {view.dependencies.map((drawn, index) => (
              <g key={`${drawn.dependency.id}-${index}`}>
                <path
                  className={`edge-dep-${drawn.kind}`}
                  d={drawn.path}
                  markerEnd={`url(#arr-dep-${drawn.kind})`}
                />
                {drawn.label ? (
                  <text
                    className={`edge-label-sub dep-${drawn.kind}`}
                    x={drawn.label.x}
                    y={drawn.label.y}
                    textAnchor="middle"
                  >
                    {drawn.label.text}
                  </text>
                ) : null}
                {drawn.pill ? (
                  <g>
                    <rect
                      className="dep-pill"
                      x={drawn.pill.x}
                      y={drawn.pill.y - 11}
                      width={140}
                      height={22}
                      rx={6}
                    />
                    <text
                      className="dep-pill-text"
                      x={drawn.pill.x + 70}
                      y={drawn.pill.y + 4}
                      textAnchor="middle"
                    >
                      {drawn.pill.text}
                    </text>
                  </g>
                ) : null}
              </g>
            ))}
          </svg>

          <div
            className="dnode dnode-goal"
            style={{ left: view.goal.x, top: view.goal.y, width: view.goal.w, height: view.goal.h }}
          >
            <div className="dn-eyebrow" aria-hidden="true">
              Goal space
            </div>
            <div className="dn-name dn-goal-name" title={data.goal.title}>
              {data.goal.title}
            </div>
            <div className="dn-goal-meta">
              <StatusChip tone={statusTone}>{data.goal.status}</StatusChip>
              <span className="badge-mono" title={`criteria revision ${data.goal.criteriaRevision}`}>
                rubric {data.goal.criteriaRevision}
              </span>
              <IdChip id={data.goal.id} label="goal id" />
            </div>
          </div>

          {view.placed.map((placed) => (
            <SpaceNode key={placed.space.id} placed={placed} />
          ))}
        </div>
      </div>
      <Legend />
    </div>
  );
}
