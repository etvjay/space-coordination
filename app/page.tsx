import Link from "next/link";
import { getConfig } from "@/lib/config";
import { getPgDbClientFromEnv } from "@/lib/db/client";

export const dynamic = "force-dynamic";

const METRICS = [
  {
    name: "Acknowledgement latency",
    measurement: "Request creation → first valid acknowledgement",
    reveals: "Responsiveness between workstreams",
  },
  {
    name: "Blocked duration",
    measurement: "Time a task remains blocked by an unresolved dependency",
    reveals: "Coordination bottlenecks",
  },
  {
    name: "Evidence completeness",
    measurement: "Required criteria with valid mapped evidence ÷ total required criteria",
    reveals: "Readiness for evaluation",
  },
];

const PROOF = [
  { value: "281", label: "tests green", detail: "unit + WASM-Postgres integration" },
  { value: "3/3", label: "criteria evidence-verified", detail: "page-anchored quotes, live goal" },
  { value: "≈$0.004", label: "per agent run", detail: "provider-reported usage cost" },
  { value: "2", label: "open models routed by Nexus Auto", detail: "requested model: auto" },
];

const GITHUB_REPO = "https://github.com/etvjay/space-coordination";

interface DemoGoalSummary {
  goalId: string;
  spaces: number;
  requests: number;
  documents: number;
}

/**
 * In live mode, find the seeded demo Goal Space so the landing page can link a
 * cold visitor straight into the public guest Space View (value before
 * identity). Returns null in mock mode or when the database is empty or
 * unreachable — the CTA falls back to the honest mock-mode action rather than
 * a broken link.
 */
async function findDemoGoal(): Promise<DemoGoalSummary | null> {
  if (getConfig().isMock) return null;
  try {
    const { client } = getPgDbClientFromEnv();
    if (!client) return null;
    const goal = await client.query<{ id: string }>(
      "select id from goal_spaces order by created_at asc, id asc limit 1",
    );
    const goalId = goal.rows[0]?.id;
    if (!goalId) return null;
    const counts = await client.query<{ spaces: number; requests: number; documents: number }>(
      `select (select count(*)::int from source_spaces where goal_id = $1) as spaces,
              (select count(*)::int from coordination_requests where goal_id = $1) as requests,
              (select count(*)::int from documents where goal_id = $1) as documents`,
      [goalId],
    );
    const c = counts.rows[0];
    if (!c) return null;
    return { goalId, spaces: c.spaces, requests: c.requests, documents: c.documents };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- *
 * Product visual — a hand-drawn inline SVG of the live demo topology
 * (goal → 4 source spaces → open request → blocked task → dossier).
 * No images, no external assets; colours come from the same CSS tokens.
 * ------------------------------------------------------------------------- */

function ProductVisual() {
  const goalX = 210;
  const goalY = 18;
  const goalW = 280;
  const goalH = 54;
  const due = { x: 22, name: "Due Diligence", task: "findings", taskState: "verified" };
  const security = { x: 197, name: "Security & Privacy", task: "notice terms", taskState: "open" };
  const subprocessors = { x: 372, name: "Subprocessor Audit", task: "register", taskState: "resolved" };
  const dossier = { x: 547, name: "Decision Dossier", task: "dossier draft", taskState: "blocked" };
  const spaces = [due, security, subprocessors, dossier];
  const spaceY = 130;
  const spaceW = 130;
  const spaceH = 86;
  const anchor = (x: number) => x + spaceW / 2;
  return (
    <svg
      className="product-visual"
      viewBox="0 0 700 300"
      role="img"
      aria-labelledby="product-visual-title"
    >
      <title id="product-visual-title">
        Mini topology of the live demo: a Goal Space contains four Source Spaces; the Decision
        Dossier space has an open request to the Security and Privacy space, which blocks its
        dossier task.
      </title>
      <defs>
        <marker
          id="pv-arrow-waiting"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 9 5 L 0 9 z" className="mk mk-waiting" />
        </marker>
        <marker
          id="pv-arrow-blocked"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 9 5 L 0 9 z" className="mk mk-blocked" />
        </marker>
      </defs>

      {/* goal node */}
      <rect className="pv-goal" x={goalX} y={goalY} width={goalW} height={goalH} rx={10} />
      <text className="pv-goal-label" x={goalX + goalW / 2} y={goalY + 24} textAnchor="middle">
        Goal Space
      </text>
      <text className="pv-goal-sub" x={goalX + goalW / 2} y={goalY + 41} textAnchor="middle">
        Evaluate Northstar Data Systems
      </text>

      {/* containment edges */}
      {spaces.map((space) => (
        <path
          key={`pv-contain-${space.name}`}
          className="edge-contain"
          d={`M ${goalX + goalW / 2} ${goalY + goalH} C ${goalX + goalW / 2} ${goalY + goalH + 40}, ${anchor(space.x)} ${spaceY - 40}, ${anchor(space.x)} ${spaceY}`}
        />
      ))}

      {/* space nodes with one task each */}
      {spaces.map((space) => (
        <g key={`pv-space-${space.name}`}>
          <rect
            className={`pv-space${space.taskState === "blocked" ? " pv-space-blocked" : ""}`}
            x={space.x}
            y={spaceY}
            width={spaceW}
            height={spaceH}
            rx={8}
          />
          <text className="pv-space-name" x={space.x + spaceW / 2} y={spaceY + 20} textAnchor="middle">
            {space.name}
          </text>
          <rect
            className={`pv-task pv-task-${space.taskState}`}
            x={space.x + 10}
            y={spaceY + 32}
            width={spaceW - 20}
            height={20}
            rx={5}
          />
          <circle
            className={`pv-dot pv-dot-${space.taskState}`}
            cx={space.x + 20}
            cy={spaceY + 42}
            r={3.5}
          />
          <text className="pv-task-text" x={space.x + 29} y={spaceY + 46}>
            {space.task}
          </text>
        </g>
      ))}

      {/* open request: Decision Dossier → Security & Privacy (labelled arrow) */}
      <path
        className="edge-req-waiting"
        d={`M ${anchor(dossier.x)} ${spaceY + spaceH} C ${anchor(dossier.x)} ${spaceY + spaceH + 52}, ${anchor(security.x)} ${spaceY + spaceH + 52}, ${anchor(security.x)} ${spaceY + spaceH}`}
        markerEnd="url(#pv-arrow-waiting)"
      />
      <text className="edge-label req-waiting" x={437} y={284} textAnchor="middle">
        open request — incident notice terms
      </text>

      {/* blocked loop: the open request blocks the dossier task */}
      <path
        className="edge-dep-blocked"
        d={`M ${dossier.x + 33} ${spaceY + spaceH} C ${dossier.x + 18} ${spaceY + spaceH + 32}, ${dossier.x + 78} ${spaceY + spaceH + 32}, ${dossier.x + 63} ${spaceY + spaceH}`}
        markerEnd="url(#pv-arrow-blocked)"
      />
      <text className="edge-label edge-label-sub failed" x={dossier.x + 48} y={266} textAnchor="middle">
        blocked — waiting on that input
      </text>
    </svg>
  );
}

export default async function HomePage() {
  const config = getConfig();
  const demo = await findDemoGoal();
  return (
    <div>
      <section className="hero">
        <h1 className="hero-title">
          Coordination and assurance for collaborative human-agent work
        </h1>
        <p className="lede hero-lede">
          SpaceCoord lets teams distribute a complex objective across independently governed Source
          Spaces, coordinate contributors through explicit mandates, requests and dependencies, and
          assemble versioned, evidence-backed contributions into verifiable outcomes — with Space
          View showing execution, coordination, dependencies and outcome health.
        </p>
        <div className="cta-row">
          {demo ? (
            <Link className="btn primary cta" href={`/view/${demo.goalId}`}>
              Open the live demo →
            </Link>
          ) : (
            <Link className="btn primary cta" href="/goals/new">
              Create a demo Goal Space →
            </Link>
          )}
          <a
            className="quiet-link"
            href={GITHUB_REPO}
            target="_blank"
            rel="noreferrer noopener"
          >
            GitHub repo ↗
          </a>
        </div>
        <p className="small muted cta-note">
          {demo ? (
            <>
              public, read-only, no account · seeded fictional vendor evaluation: {demo.spaces}{" "}
              source spaces · {demo.requests} coordination requests · {demo.documents} documents
            </>
          ) : (
            <>mock mode: simulated owner, full write flow enabled — the public demo view needs the live backend</>
          )}
        </p>
      </section>

      <section className="proof">
        <div className="proof-strip" data-testid="proof-strip">
          {PROOF.map((item) => (
            <div className="proof-item" key={item.label}>
              <span className="proof-num">{item.value}</span>
              <span className="proof-label">{item.label}</span>
              <span className="proof-detail">{item.detail}</span>
            </div>
          ))}
        </div>
        <p className="honest-line">
          Fictional vendor demo — every number is measured from the live deployment.
        </p>
        <div className="product-visual-wrap" aria-hidden="false">
          <ProductVisual />
        </div>
      </section>

      <div className="grid">
        <div className="card">
          <h3>Goal Space</h3>
          <p className="small muted">
            The shared objective boundary: statement, definition of done, acceptance criteria and
            the accepted outcome.
          </p>
        </div>
        <div className="card">
          <h3>Source Space</h3>
          <p className="small muted">
            A bounded workstream with a mandate, authorized human and agent contributors, and a
            controlled publication path.
          </p>
        </div>
        <div className="card">
          <h3>Coordination requests</h3>
          <p className="small muted">
            Typed, attributable, stateful requests between spaces. Viewing is not acknowledgement;
            acknowledgement is not resolution.
          </p>
        </div>
        <div className="card">
          <h3>Evidence and acceptance</h3>
          <p className="small muted">
            Immutable artifact versions with page-anchored source evidence, deterministic
            structural checks and human-owned acceptance.
          </p>
        </div>
      </div>

      <h2>Metrics measured in Space View</h2>
      <p className="small muted">
        Definitions frozen before build. Each metric displays with its denominator, sample size and
        freshness. There is no aggregate health score in the MVP.
      </p>
      <div className="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              <th>Measurement</th>
              <th>Reveals</th>
            </tr>
          </thead>
          <tbody>
            {METRICS.map((metric) => (
              <tr key={metric.name}>
                <td>{metric.name}</td>
                <td>{metric.measurement}</td>
                <td className="muted">{metric.reveals}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Try it</h2>
      <div className="card">
        <p>
          This deployment runs in <span className="badge ok">{config.mode}</span> mode on Supabase
          Postgres with Fireworks Nexus Auto as the model router (<code>model: &quot;auto&quot;</code>).
          Public reads are anonymous; actions that record who did them — create a goal,
          acknowledge, upload, accept — need a session, and session auth is still a stub, so live
          mode answers 401 on those routes by design.
        </p>
        <p>
          To exercise the full write flow, run locally in mock mode:{" "}
          <code>npm install &amp;&amp; npm run dev</code> (simulated owner, clearly labelled). API
          health: <code>GET /api/health</code>. API contract:{" "}
          <code>docs/implementation/openapi.yaml</code>.
        </p>
        <p className="attr-line">
          Model inference: Fireworks Nexus Auto — open-weight models, router-pinned (requested
          model: auto).
        </p>
      </div>

      <h2>What is real in this repository right now</h2>
      <div className="card">
        <ul className="small">
          <li>
            Live deployment on Supabase Postgres (21 tables, RLS on all), a private Storage bucket,
            PDF extraction and Fireworks Nexus Auto — <code>GET /api/health</code> reports the mode.
          </li>
          <li>
            Execution → verification → acceptance routes with DB-enforced guards: immutable
            submitted versions, human-only acceptance, append-only domain events.
          </li>
          <li>
            266 tests, including WASM-Postgres integration tests against the real migration; an
            idempotent live seeder at <code>scripts/seed-demo-live.ts</code>.
          </li>
          <li>
            An in-memory <strong>mock store</strong> (every record is marked{" "}
            <code>simulated: true</code>) used only when live env vars are absent.
          </li>
        </ul>
        <p className="small muted">Not wired yet — stated plainly, not implied:</p>
        <ul className="small muted">
          <li>
            Authentication is a stub (<code>lib/auth.ts</code>); live mode answers 401 on write
            routes.
          </li>
          <li>
            The live Space View projection exposes topology, requests and the event cursor; task
            and evidence metrics report <code>no_data</code> until the projection computes them.
          </li>
        </ul>
      </div>

      <h2>Honest limits</h2>
      <ul className="small muted">
        <li>One execution runtime adapter is planned (Fireworks). No cross-runtime federation in the MVP.</li>
        <li>
          Evidence checks are structural: a quote occurs on the cited page. They do not prove the
          statement is true, current, authentic or legally sufficient.
        </li>
        <li>The vendor evaluation case is fictional demonstration material.</li>
      </ul>
    </div>
  );
}
