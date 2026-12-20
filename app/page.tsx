import Link from "next/link";
import { ArrowRightIcon, ExternalLinkIcon } from "@/components/icons";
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
  { value: "358", label: "tests green", detail: "unit + WASM-Postgres integration" },
  { value: "3/3", label: "criteria evidence-verified", detail: "page-anchored quotes, live goal" },
  { value: "≈$0.004", label: "per agent run", detail: "provider-reported usage cost" },
  { value: "3", label: "open models routed by Nexus Auto", detail: "requested model: auto" },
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

const PV_SPACES = [
  { x: 14, name: "Due diligence", task: "findings", state: "verified" },
  { x: 175, name: "Security & privacy", task: "notice terms", state: "open" },
  { x: 336, name: "Subprocessor audit", task: "register", state: "resolved" },
  { x: 497, name: "Decision dossier", task: "dossier draft", state: "blocked" },
] as const;

function ProductVisual() {
  const goal = { x: 170, y: 18, w: 320, h: 70 };
  const goalCx = goal.x + goal.w / 2;
  const spaceY = 158;
  const spaceW = 146;
  const spaceH = 116;
  const center = (x: number) => x + spaceW / 2;
  const security = PV_SPACES[1];
  const dossier = PV_SPACES[3];

  return (
    <svg viewBox="0 0 660 400" role="img" aria-labelledby="product-visual-title">
      <title id="product-visual-title">
        Schematic of the live demo: a Goal Space contains four Source Spaces; the Decision Dossier
        space has an open request to the Security and Privacy space, which blocks its dossier task.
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
      <rect className="pv-goal" x={goal.x} y={goal.y} width={goal.w} height={goal.h} rx={12} />
      <text className="pv-goal-label" x={goal.x + 18} y={goal.y + 26}>
        Goal space
      </text>
      <text className="pv-goal-title" x={goal.x + 18} y={goal.y + 50}>
        Evaluate Northstar Data Systems
      </text>

      {/* containment edges */}
      {PV_SPACES.map((space) => (
        <path
          key={`pv-contain-${space.name}`}
          className="edge-contain"
          d={`M ${goalCx} ${goal.y + goal.h} C ${goalCx} ${goal.y + goal.h + 36}, ${center(space.x)} ${spaceY - 38}, ${center(space.x)} ${spaceY}`}
        />
      ))}

      {/* space nodes with one task each */}
      {PV_SPACES.map((space) => (
        <g key={`pv-space-${space.name}`}>
          <rect
            className={`pv-space${space.state === "blocked" ? " pv-space-blocked" : ""}`}
            x={space.x}
            y={spaceY}
            width={spaceW}
            height={spaceH}
            rx={12}
          />
          <text className="pv-space-name" x={space.x + 12} y={spaceY + 24}>
            {space.name}
          </text>
          <rect
            className={`pv-task pv-task-${space.state}`}
            x={space.x + 10}
            y={spaceY + 40}
            width={spaceW - 20}
            height={28}
            rx={4}
          />
          <circle
            className={`pv-dot pv-dot-${space.state}`}
            cx={space.x + 22}
            cy={spaceY + 54}
            r={3.5}
          />
          <text className="pv-task-text" x={space.x + 32} y={spaceY + 58}>
            {space.task}
          </text>
          <text className={`pv-status pv-status-${space.state}`} x={space.x + 12} y={spaceY + 94}>
            {space.state}
          </text>
        </g>
      ))}

      {/* open request: Decision Dossier → Security & Privacy (labelled arrow) */}
      <path
        className="edge-req-waiting"
        d={`M ${center(dossier.x)} ${spaceY + spaceH} C ${center(dossier.x)} ${spaceY + spaceH + 70}, ${center(security.x)} ${spaceY + spaceH + 70}, ${center(security.x)} ${spaceY + spaceH}`}
        markerEnd="url(#pv-arrow-waiting)"
      />
      <text className="edge-label req-waiting" x={409} y={366} textAnchor="middle">
        open request — incident notice terms
      </text>

      {/* blocked loop: the open request blocks the dossier task */}
      <path
        className="edge-dep-blocked"
        d={`M ${dossier.x + 46} ${spaceY + spaceH} C ${dossier.x + 30} ${spaceY + spaceH + 34}, ${dossier.x + 106} ${spaceY + spaceH + 34}, ${dossier.x + 90} ${spaceY + spaceH}`}
        markerEnd="url(#pv-arrow-blocked)"
      />
      <text
        className="edge-label edge-label-sub failed"
        x={dossier.x + 73}
        y={spaceY + spaceH + 48}
        textAnchor="middle"
      >
        blocked by that request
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
        <div className="hero-copy">
          <h1 className="hero-title">What the agent did, what it cost, what is blocked</h1>
          <p className="hero-lede">
            SpaceCoord keeps the record of human-agent work: agents run on Fireworks Nexus Auto,
            evidence is anchored to the page it came from, and a person accepts the outcome. Space
            View is the read-only projection of that record — execution, coordination, dependencies
            and health.
          </p>
          <div className="cta-row">
            {demo ? (
              <Link className="btn primary cta" href={`/view/${demo.goalId}`}>
                Open the live demo
                <ArrowRightIcon size={16} />
              </Link>
            ) : (
              <Link className="btn primary cta" href="/goals/new">
                Create a demo Goal Space
                <ArrowRightIcon size={16} />
              </Link>
            )}
            <a
              className="quiet-link"
              href={GITHUB_REPO}
              target="_blank"
              rel="noreferrer noopener"
            >
              GitHub
              <ExternalLinkIcon size={14} />
            </a>
          </div>
          <p className="cta-note">
            {demo ? (
              <>
                public, read-only, no account · seeded synthetic fixture world (Northstar Data
                Systems): {demo.spaces} source spaces · {demo.requests} coordination requests ·{" "}
                {demo.documents} documents · real-document case:{" "}
                <Link href="/view/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02">
                  Pegasystems public DPA
                </Link>
              </>
            ) : (
              <>
                mock mode: simulated owner, full write flow enabled — the public demo view needs
                the live backend
              </>
            )}
          </p>
        </div>

        <figure className="pv-frame">
          <div className="pv-bar">
            <span className="pv-bar-title">topology of the seeded demo</span>
            <span>public · read-only</span>
          </div>
          <ProductVisual />
          <figcaption className="pv-caption">
            Schematic of the seeded demo — 4 source spaces, one open request, one blocked task.
            Lights: verified, open, resolved, blocked.
          </figcaption>
        </figure>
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
      </section>

      <section className="section">
        <div className="section-head">
          <h2>What the record holds</h2>
        </div>
        <div className="defs">
          <div className="def">
            <h3>Goal Space</h3>
            <p>
              The shared objective boundary: statement, definition of done, acceptance criteria and
              the accepted outcome.
            </p>
          </div>
          <div className="def">
            <h3>Source Space</h3>
            <p>
              A bounded workstream with a mandate, authorized human and agent contributors, and a
              controlled publication path.
            </p>
          </div>
          <div className="def">
            <h3>Coordination requests</h3>
            <p>
              Typed, attributable, stateful requests between spaces. Viewing is not acknowledgement;
              acknowledgement is not resolution.
            </p>
          </div>
          <div className="def">
            <h3>Evidence and acceptance</h3>
            <p>
              Immutable artifact versions with page-anchored source evidence, deterministic
              structural checks and human-owned acceptance.
            </p>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Metrics measured in Space View</h2>
          <p>
            Definitions frozen before build. Each metric displays with its denominator, sample size
            and freshness. There is no aggregate health score in the MVP.
          </p>
        </div>
        <div className="table-wrap">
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
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Try it</h2>
        </div>
        <div className="panel">
          <div className="panel-body">
            <p>
              This deployment runs in <span className="badge-mono">{config.mode}</span> mode on
              Supabase Postgres with Fireworks Nexus Auto as the model router (
              <code>model: &quot;auto&quot;</code>). Public reads are anonymous; actions that record
              who did them — create a goal, acknowledge, upload, accept — need a session, and
              session auth is still a stub, so live mode answers 401 on those routes by design.
            </p>
            <p>
              To exercise the full write flow, run locally in mock mode:{" "}
              <code>npm install &amp;&amp; npm run dev</code> (simulated owner, clearly labelled).
              API health: <code>GET /api/health</code>. API contract:{" "}
              <code>docs/implementation/openapi.yaml</code>.
            </p>
            <p className="attr-line">
              Model inference: Fireworks Nexus Auto — open-weight models, router-pinned (requested
              model: auto).
            </p>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>What is real in this repository right now</h2>
        </div>
        <div className="panel">
          <div className="panel-body">
            <ul className="small">
              <li>
                Live deployment on Supabase Postgres (21 tables, RLS on all), a private Storage
                bucket, PDF extraction and Fireworks Nexus Auto — <code>GET /api/health</code>{" "}
                reports the mode.
              </li>
              <li>
                Execution → verification → acceptance routes with DB-enforced guards: immutable
                submitted versions, human-only acceptance, append-only domain events.
              </li>
              <li>
                358 tests, including WASM-Postgres integration tests against the real migration; an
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
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Honest limits</h2>
        </div>
        <ul className="small muted">
          <li>
            Two execution runtime adapters ship (fireworks-nexus, openai-compatible); this deployment
            configures only fireworks-nexus, so openai-compatible answers 501 RUNTIME_NOT_CONFIGURED
            until a second provider credential is set. No federation of one task across runtimes.
          </li>
          <li>
            Evidence checks are structural and integrity-bound: a quote occurs on the cited page and
            stored page text and bytes still match their recorded hashes; freshness is reported from
            the document date. They do not prove the statement is true, current in operation,
            authentic beyond the hash, or legally sufficient. The model-assisted support assessment
            is advisory, recorded separately, and never sets acceptance.
          </li>
          <li>
            The demo case evaluates Pegasystems&apos; publicly published Data Processing Addendum
            (Revised August 2024, 23 pages); the vendor&apos;s document and quotes are its own words,
            the rubric and Goal Space are ours. The Northstar Data Systems packet is a synthetic
            fixture used by tests.
          </li>
        </ul>
      </section>
    </div>
  );
}
