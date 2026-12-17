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

interface DemoGoalSummary {
  goalId: string;
  spaces: number;
  requests: number;
  documents: number;
}

/**
 * In live mode, find the seeded demo Goal Space so the landing page can link a cold
 * visitor straight into the public guest Space View (value before identity). Returns
 * null in mock mode or when the database is empty or unreachable — the CTA is simply
 * absent rather than broken.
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

export default async function HomePage() {
  const config = getConfig();
  const demo = await findDemoGoal();
  return (
    <div>
      <h1>Coordination and assurance for collaborative human-agent work</h1>
      <p className="lede">
        SpaceCoord lets teams distribute a complex objective across independently governed Source
        Spaces, coordinate contributors through explicit mandates, requests and dependencies, and
        assemble versioned, evidence-backed contributions into verifiable outcomes — with Space
        View showing execution, coordination, dependencies and outcome health.
      </p>
      <p className="small muted">
        First use case: a project owner running a vendor evaluation across parallel human and agent
        workstreams, where every acceptance decision must trace to a versioned artifact and
        source-anchored evidence.
      </p>

      {demo ? (
        <p>
          <Link className="btn primary" href={`/view/${demo.goalId}`}>
            Open the live demo Space View →
          </Link>{" "}
          <span className="small muted">
            public, read-only, no account · seeded fictional vendor evaluation: {demo.spaces} source
            spaces · {demo.requests} coordination requests · {demo.documents} documents
          </span>
        </p>
      ) : (
        <p>
          <Link className="btn primary" href="/goals/new">
            Create a Goal Space →
          </Link>{" "}
          <span className="small muted">mock mode: simulated owner, full write flow enabled</span>
        </p>
      )}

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
        Definitions frozen before build (docs/product-definitions.md §6). Each metric displays
        with its denominator, sample size and freshness. There is no aggregate health score in
        the MVP.
      </p>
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

      <h2>Try it</h2>
      <div className="card">
        <p>
          This deployment runs in <span className="badge ok">{config.mode}</span> mode on Supabase
          Postgres with Fireworks Nexus Auto as the model router (<code>model: &quot;auto&quot;</code>
          ). Public reads are anonymous; actions that record who did them — create a goal,
          acknowledge, upload, accept — need a session, and session auth is still a stub, so live
          mode answers 401 on those routes by design.
        </p>
        <p>
          To exercise the full write flow, run locally in mock mode:{" "}
          <code>npm install &amp;&amp; npm run dev</code> (simulated owner, clearly labelled). API
          contract: <code>docs/implementation/openapi.yaml</code>.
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
            191 tests, including WASM-Postgres integration tests against the real migration; an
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
