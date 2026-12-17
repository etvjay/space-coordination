import Link from "next/link";
import { getConfig } from "@/lib/config";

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

export default function HomePage() {
  const config = getConfig();
  return (
    <div>
      <h1>Coordination and assurance for collaborative human-agent work</h1>
      <p className="lede">
        SpaceCoord lets teams distribute a complex objective across independently governed Source
        Spaces, coordinate contributors through explicit mandates, requests and dependencies, and
        assemble versioned, evidence-backed contributions into verifiable outcomes — with Space
        View showing execution, coordination, dependencies and outcome health.
      </p>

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

      <h2>Try the scaffold</h2>
      <div className="card">
        <p>
          <Link href="/goals/new">Create a Goal Space</Link> through the real{" "}
          <code>POST /api/v1/goals</code> handler, then open its Goal, Space View and Events
          routes. The API surface mirrors{" "}
          <code>docs/implementation/openapi.yaml</code>.
        </p>
        <p className="small muted">
          Current mode: <span className="badge">{config.mode}</span>{" "}
          {config.isMock ? (
            <>
              — missing for live:{" "}
              <code>{config.missingForLive.join(", ") || "SPACECOORD_MODE=mock"}</code>
            </>
          ) : null}
        </p>
      </div>

      <h2>What is real in this repository right now</h2>
      <div className="card">
        <ul className="small">
          <li>Next.js App Router shell: landing page, Goal / Space View / Events routes, API health.</li>
          <li>
            <code>/api/v1</code> route handlers with zod validation, idempotency keys, typed
            responses and documented status semantics.
          </li>
          <li>
            An in-memory <strong>mock store</strong> (every record is marked{" "}
            <code>simulated: true</code>) used only when live env vars are absent.
          </li>
          <li>
            <code>supabase/migrations/001_initial_schema.sql</code> and the fixture PDF pipeline
            (<code>scripts/build_fixtures.py</code>).
          </li>
        </ul>
        <p className="small muted">Not wired yet — stated plainly, not implied:</p>
        <ul className="small muted">
          <li>Authentication is a stub (<code>lib/auth.ts</code>); live mode answers 401.</li>
          <li>
            The Supabase-backed store is not implemented (<code>lib/store/live-store.ts</code>{" "}
            answers 503 BACKEND_NOT_CONFIGURED).
          </li>
          <li>
            Fireworks execution, deterministic evidence checks and Space View metrics are separate
            workstreams; metrics report <code>no_data</code> until real records exist.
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
