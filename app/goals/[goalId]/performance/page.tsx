import { notFound } from "next/navigation";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";
import { StoreError } from "@/lib/store/types";

export const dynamic = "force-dynamic";

function pct(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 1000) / 10}%`;
}

function usd(value: number): string {
  return `$${value.toFixed(4)}`;
}

function when(value: string | null): string {
  if (value === null) return "—";
  return value.replace("T", " ").slice(0, 16) + " UTC";
}

function ms(value: number | null): string {
  return value === null ? "—" : `${value} ms`;
}

export default async function PerformancePage({
  params,
}: {
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();

  let performance;
  try {
    performance = await getStore().getGoalPerformance(goalId);
  } catch (error) {
    if (error instanceof StoreError && error.httpStatus === 404) notFound();
    throw error;
  }
  if (!performance) notFound();

  const { agents, humans, totals } = performance;

  return (
    <div>
      <p className="small muted">
        Who did what on this Goal Space and how it turned out. Every figure is computed from
        stored rows (executions, artifact versions, acceptance decisions, verification runs,
        memberships, mandates, domain events). A rate is a ratio over its stated denominator and
        shows <strong>—</strong> when nothing finished yet, never 0 for missing data. Acceptance is
        a human decision record, not a quality score. API:{" "}
        <code>GET /api/v1/goals/{goalId}/performance</code>
      </p>

      <div className="stats-row">
        <div className="stat">
          <div className="stat-top">
            <span className="stat-label">Executions</span>
          </div>
          <div className="stat-val">{totals.executions}</div>
          <div className="stat-den">all agent executions on this goal</div>
        </div>
        <div className="stat">
          <div className="stat-top">
            <span className="stat-label">Recorded cost</span>
          </div>
          <div className="stat-val">{usd(totals.total_cost_usd)}</div>
          <div className="stat-den">provider-reported cost_usd</div>
        </div>
        <div className="stat">
          <div className="stat-top">
            <span className="stat-label">Artifact versions</span>
          </div>
          <div className="stat-val">{totals.artifact_versions}</div>
          <div className="stat-den">{totals.accepted_versions} accepted by a human</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Agents</h2>
          <span className="ph-sub">scope = union of the agent&apos;s mandates on this goal</span>
        </div>
        <div className="panel-body">
          {agents.length === 0 ? (
            <p className="muted">
              No agent principal holds a mandate on this goal yet. Create one in the goal console
              (Agent principals), then issue a mandate to it.
            </p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Scope</th>
                    <th>Executions</th>
                    <th>Success</th>
                    <th>Avg duration</th>
                    <th>Cost</th>
                    <th>Models / runtimes</th>
                    <th>Versions</th>
                    <th>Acceptance</th>
                    <th>Anchors</th>
                    <th>Last active</th>
                  </tr>
                </thead>
                <tbody>
                  {agents.map((agent) => (
                    <tr key={agent.principal_id}>
                      <td>
                        {agent.display_name}
                        <div className="small muted">
                          <code>{agent.principal_id.slice(0, 8)}</code>
                        </div>
                      </td>
                      <td>
                        {agent.scope.source_space_names.length === 0
                          ? "—"
                          : agent.scope.source_space_names.join(", ")}
                        <div className="small muted">
                          {agent.scope.mandates_active}/{agent.scope.mandates_total} mandates
                          active
                        </div>
                      </td>
                      <td className="num">
                        {agent.executions.total}
                        <div className="small muted">
                          {agent.executions.completed} done · {agent.executions.failed} failed
                        </div>
                      </td>
                      <td className="num">{pct(agent.executions.success_rate)}</td>
                      <td className="num">{ms(agent.executions.avg_duration_ms)}</td>
                      <td className="num">{usd(agent.executions.total_cost_usd)}</td>
                      <td>
                        {agent.executions.models_served.length === 0
                          ? "—"
                          : agent.executions.models_served.map((model) => (
                              <div key={model} className="badge-mono">
                                {model}
                              </div>
                            ))}
                        {agent.executions.runtimes_served.length > 0 ? (
                          <div className="small muted">
                            runtime: {agent.executions.runtimes_served.join(", ")}
                          </div>
                        ) : null}
                      </td>
                      <td className="num">
                        {agent.artifacts.versions_produced}
                        <div className="small muted">
                          {agent.artifacts.pending_review} awaiting review
                        </div>
                      </td>
                      <td className="num">
                        {pct(agent.artifacts.acceptance_rate)}
                        <div className="small muted">
                          {agent.artifacts.accepted} accepted ·{" "}
                          {agent.artifacts.revision_requested} revision · {agent.artifacts.rejected}{" "}
                          rejected
                        </div>
                      </td>
                      <td className="num">{agent.evidence_anchors_recorded}</td>
                      <td className="small">{when(agent.last_active_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Humans</h2>
          <span className="ph-sub">scope = role membership (goal-wide or one Source Space)</span>
        </div>
        <div className="panel-body">
          {humans.length === 0 ? (
            <p className="muted">
              No human principal has acted on this goal yet. Commands, decisions and uploads by
              signed-in humans appear here as soon as they are recorded in the event ledger.
            </p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Human</th>
                    <th>Roles</th>
                    <th>Commands</th>
                    <th>Acceptance decisions</th>
                    <th>Verifications run</th>
                    <th>Documents uploaded</th>
                    <th>Last active</th>
                  </tr>
                </thead>
                <tbody>
                  {humans.map((human) => (
                    <tr key={human.principal_id}>
                      <td>
                        {human.display_name}
                        <div className="small muted">
                          <code>{human.principal_id.slice(0, 8)}</code>
                        </div>
                      </td>
                      <td>
                        {human.roles.length === 0 ? (
                          <span className="muted">—</span>
                        ) : (
                          human.roles.map((role, index) => (
                            <div key={`${role.role}-${role.source_space_id ?? "goal"}-${index}`}>
                              <span className="badge-mono">{role.role}</span>{" "}
                              <span className="small muted">
                                {role.scope === "goal"
                                  ? "whole goal"
                                  : role.source_space_name ?? role.source_space_id}
                                {role.status !== "active" ? ` (${role.status})` : ""}
                              </span>
                            </div>
                          ))
                        )}
                      </td>
                      <td className="num">{human.commands.total}</td>
                      <td className="num">
                        {human.acceptance_decisions.total}
                        <div className="small muted">
                          {human.acceptance_decisions.accepted} accepted ·{" "}
                          {human.acceptance_decisions.revision_requested} revision ·{" "}
                          {human.acceptance_decisions.rejected} rejected
                        </div>
                      </td>
                      <td className="num">{human.verifications_run}</td>
                      <td className="num">{human.documents_uploaded}</td>
                      <td className="small">{when(human.last_active_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <p className="small muted">{performance.note}</p>
    </div>
  );
}
