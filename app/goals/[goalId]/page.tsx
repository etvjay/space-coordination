import Link from "next/link";
import { notFound } from "next/navigation";
import { GoalConsole } from "@/components/GoalConsole";
import { IdChip } from "@/components/IdChip";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function GoalPage({
  params,
}: {
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();
  const store = getStore();
  const goal = await store.getGoal(goalId);
  if (!goal) notFound();
  const projection = await store.getSpaceView(goalId);

  return (
    <div className="doc">
      <p className="small">
        <Link className="link" href={`/view/${goalId}`}>
          Public read-only Space View
        </Link>
        {" · "}
        <Link className="link" href={`/goals/${goalId}/dossier`}>
          Decision dossier
        </Link>
      </p>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2>Objective</h2>
          </div>
        </div>
        <div className="panel-body">
          <p>{goal.objective}</p>
          <dl className="kv">
            <dt>Goal id</dt>
            <dd>
              <IdChip id={goal.id} label="goal id" />
            </dd>
            <dt>Owner principal</dt>
            <dd>
              <IdChip id={goal.owner_principal_id} label="owner principal" />
            </dd>
            <dt>Status</dt>
            <dd>{goal.status}</dd>
            <dt>Criteria revision</dt>
            <dd>{goal.criteria_revision}</dd>
            <dt>Created</dt>
            <dd className="mono">{goal.created_at}</dd>
            <dt>Constraints</dt>
            <dd>
              {goal.constraints.length === 0 ? (
                <span className="muted">none recorded</span>
              ) : (
                <ul>
                  {goal.constraints.map((constraint) => (
                    <li key={constraint}>{constraint}</li>
                  ))}
                </ul>
              )}
            </dd>
          </dl>
        </div>
      </div>

      {projection !== null ? (
        <GoalConsole goalId={goalId} initial={projection} />
      ) : (
        <div className="panel">
          <div className="empty">
            <h3>Console unavailable</h3>
            <p>
              The Space View projection for this goal could not be loaded, so the authoring console
              has nothing to work from. The read-only view above is unaffected.
            </p>
          </div>
        </div>
      )}

      <h2>Definition of done</h2>
      <p className="small muted">
        Evaluation criteria, not automatic certifications. Every mandatory criterion needs an
        explicit status and valid mapped evidence before an acceptance decision.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Criterion id</th>
              <th>Title</th>
              <th>Mandatory</th>
            </tr>
          </thead>
          <tbody>
            {goal.definition_of_done.map((criterion) => (
              <tr key={criterion.id}>
                <td>
                  <code>{criterion.id}</code>
                </td>
                <td>{criterion.title}</td>
                <td>{criterion.mandatory ? "yes" : "no"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>API surface for this goal</h2>
      <div className="panel">
        <div className="panel-body small">
          <ul>
            <li>
              <code>GET /api/v1/goals/{goalId}</code> — this Goal Space
            </li>
            <li>
              <code>GET /api/v1/goals/{goalId}/space-view</code> —{" "}
              <Link className="link" href={`/goals/${goalId}/space-view`}>
                Space View
              </Link>
            </li>
            <li>
              <code>GET /api/v1/goals/{goalId}/events?after=0&amp;limit=100</code> —{" "}
              <Link className="link" href={`/goals/${goalId}/events`}>
                durable events
              </Link>
            </li>
            <li>
              <code>POST /api/v1/goals/{goalId}/source-spaces</code> — create a Source Space
              (requires <code>Idempotency-Key</code>)
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
