import Link from "next/link";
import { notFound } from "next/navigation";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

function verificationTone(result: string): StatusTone {
  if (result === "passed") return "ok";
  if (result === "failed" || result === "error") return "failed";
  return "waiting";
}

function decisionTone(decision: string): StatusTone {
  if (decision === "accepted") return "ok";
  if (decision === "rejected") return "failed";
  if (decision === "revision_requested") return "waiting";
  return "neutral";
}

export default async function DecisionDossierPage({
  params,
}: {
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();
  const goal = await getStore().getGoal(goalId);
  if (!goal) notFound();
  const dossier = await getStore().getDecisionDossier(goalId);

  if (!dossier) {
    return (
      <div>
        <div className="view-head">
          <h1>{goal.title}</h1>
          <span className="vh-sub">Decision dossier · not assembled yet</span>
        </div>
        <div className="card">
          <h3>Dossier not assembled yet</h3>
          <p>
            No decision dossier has been assembled for this goal yet. The dossier composes only from
            accepted artifact versions and explicit unresolved items — never from draft, submitted,
            revision-requested or rejected versions.
          </p>
          <p className="small muted">
            No accepted versions → the dossier cannot compose yet.
          </p>
          <p className="small">
            <Link href={`/goals/${goalId}`}>← Back to Goal Space</Link>
          </p>
        </div>
      </div>
    );
  }

  const content = dossier.content;

  return (
    <div>
      <div className="view-head">
        <h1>{content.goal.title}</h1>
        <span className="vh-sub">Decision dossier · generated {content.generated_at}</span>
      </div>

      <div className="btn-row">
        <StatusChip tone="neutral">basis: accepted versions only</StatusChip>
        <span className="badge-mono" title="dossier artifact version">
          {dossier.artifact_version.id}
        </span>
        <span className="mock-tag">schema {content.schema_version}</span>
      </div>

      <div className="disclaimer-note" role="note" data-testid="dossier-disclaimer">
        <b>Disclaimer.</b> {content.disclaimer}
      </div>

      <div className="card">
        <dl className="kv small">
          <dt>Goal id</dt>
          <dd>
            <code>{content.goal.id}</code>
          </dd>
          <dt>Generated at</dt>
          <dd>{content.generated_at}</dd>
          <dt>Basis</dt>
          <dd>accepted versions only — never draft, submitted or rejected versions</dd>
          <dt>Assembled by</dt>
          <dd>
            <code>{content.assembled_by_principal_id}</code>
          </dd>
          <dt>Criteria revision</dt>
          <dd>{content.goal.criteria_revision}</dd>
          <dt>Dossier artifact</dt>
          <dd>
            {dossier.artifact.name} ({dossier.artifact.artifact_type}) · v
            {dossier.artifact_version.version_number} ·{" "}
            <code>{dossier.artifact_version.id}</code>
          </dd>
        </dl>
      </div>

      <h2>Executive summary</h2>
      <div className="card">
        <p>{content.executive_summary}</p>
      </div>

      <h2>Accepted versions (basis)</h2>
      {content.accepted_versions.length === 0 ? (
        <div className="card">
          <p className="small muted">No accepted versions are recorded in this dossier.</p>
        </div>
      ) : (
        <div className="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>Artifact</th>
                <th>Type</th>
                <th>Version</th>
                <th>Version id</th>
                <th>Accepted</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {content.accepted_versions.map((version) => (
                <tr key={version.artifact_version_id}>
                  <td>{version.artifact_name}</td>
                  <td className="small">{version.artifact_type}</td>
                  <td>v{version.version_number}</td>
                  <td>
                    <code>{version.artifact_version_id}</code>
                  </td>
                  <td className="small">
                    {version.accepted_at ?? <span className="muted">not recorded</span>}
                    <br />
                    <span className="muted">
                      by{" "}
                      <code>{version.accepted_by_principal_id ?? "not recorded"}</code>
                    </span>
                  </td>
                  <td className="small">
                    {version.reason ?? <span className="muted">no reason recorded</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Criteria</h2>
      <p className="small muted">
        Evaluation criteria mapped to evidence anchors in accepted versions only. A criterion with
        no valid evidence in accepted versions is shown explicitly as missing — never hidden.
      </p>
      <div className="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>Criterion id</th>
              <th>Title</th>
              <th>Required</th>
              <th>State</th>
              <th>Evidence anchors</th>
            </tr>
          </thead>
          <tbody>
            {content.criteria.map((criterion) => (
              <tr key={criterion.criterion_id}>
                <td>
                  <code>{criterion.criterion_id}</code>
                </td>
                <td>{criterion.title}</td>
                <td>{criterion.required ? "yes" : "no"}</td>
                <td>
                  <StatusChip tone={criterion.state === "supported" ? "ok" : "waiting"}>
                    {criterion.state}
                  </StatusChip>
                </td>
                <td>{criterion.evidence.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Criterion evidence</h2>
      {content.criteria.map((criterion) => (
        <div className="card" key={criterion.criterion_id}>
          <h3>
            {criterion.title} <code className="small">{criterion.criterion_id}</code>{" "}
            <StatusChip tone={criterion.state === "supported" ? "ok" : "waiting"}>
              {criterion.state}
            </StatusChip>
          </h3>
          {criterion.state === "missing" ? (
            <p className="small muted">no valid evidence in accepted versions</p>
          ) : criterion.evidence.length === 0 ? (
            <p className="small muted">No evidence anchors are recorded for this criterion.</p>
          ) : (
            criterion.evidence.map((anchor, index) => (
              <blockquote
                key={`${anchor.artifact_version_id}-${anchor.criterion_id}-${anchor.page_number}-${index}`}
                className="quote-card"
                cite={`document ${anchor.document_id} page ${anchor.page_number}`}
              >
                <p className="quote-text">{anchor.quote_text}</p>
                <div className="quote-source">
                  <span className="quote-file" title={anchor.document_filename ?? anchor.document_id}>
                    {anchor.document_filename ?? anchor.document_id}
                  </span>
                  <span>page {anchor.page_number}</span>
                  <span className="badge-mono" title={`accepted version ${anchor.artifact_version_id}`}>
                    version {anchor.artifact_version_id.slice(0, 8)}…
                  </span>
                  {anchor.locator ? <span>locator {anchor.locator}</span> : null}
                </div>
              </blockquote>
            ))
          )}
          {criterion.accepted_versions.length > 0 ? (
            <p className="small muted">
              Accepted versions cited:{" "}
              {criterion.accepted_versions.map((version, index) => (
                <span key={`${version.artifact_version_id}-${index}`}>
                  {index > 0 ? ", " : null}
                  {version.artifact_name} v{version.version_number} (
                  <code>{version.artifact_version_id}</code>)
                </span>
              ))}
            </p>
          ) : null}
        </div>
      ))}

      <h2>Unresolved items</h2>
      <div className="card">
        <h3>Open coordination requests</h3>
        {content.unresolved.open_requests.length === 0 ? (
          <p className="small muted">none recorded</p>
        ) : (
          <ul className="small">
            {content.unresolved.open_requests.map((request) => (
              <li key={request.id}>
                {request.title} — <span className="badge">{request.state}</span>{" "}
                <code>{request.id}</code> · target space <code>{request.target_space_id}</code>
              </li>
            ))}
          </ul>
        )}

        <h3>Blocked tasks</h3>
        {content.unresolved.blocked_tasks.length === 0 ? (
          <p className="small muted">none recorded</p>
        ) : (
          <ul className="small">
            {content.unresolved.blocked_tasks.map((task) => (
              <li key={task.id}>
                {task.title} — <span className="badge">{task.status}</span>{" "}
                <code>{task.id}</code>
              </li>
            ))}
          </ul>
        )}

        <h3>Uncovered criteria</h3>
        {content.unresolved.uncovered_criteria.length === 0 ? (
          <p className="small muted">none recorded</p>
        ) : (
          <ul className="small">
            {content.unresolved.uncovered_criteria.map((criterionId) => (
              <li key={criterionId}>
                <code>{criterionId}</code>
              </li>
            ))}
          </ul>
        )}

        <h3>Pending decisions</h3>
        {content.unresolved.pending_decisions.length === 0 ? (
          <p className="small muted">none recorded</p>
        ) : (
          <ul className="small">
            {content.unresolved.pending_decisions.map((decision) => (
              <li key={decision.acceptance_decision_id}>
                <span className="badge">{decision.decision}</span> {decision.reason} · version{" "}
                <code>{decision.artifact_version_id}</code>{" "}
                <span className="muted">· {decision.created_at}</span>
              </li>
            ))}
          </ul>
        )}

        {content.unresolved.unverified_anchor_count > 0 ? (
          <p className="small flagged">
            {content.unresolved.unverified_anchor_count} evidence anchor(s) are unverified.
          </p>
        ) : null}
      </div>

      <h2>Verification results</h2>
      {content.verification_runs.length === 0 ? (
        <div className="card">
          <p className="small muted">No verification runs recorded.</p>
        </div>
      ) : (
        <div className="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>Run id</th>
                <th>Version id</th>
                <th>Result</th>
                <th>Check set</th>
                <th>Completed</th>
              </tr>
            </thead>
            <tbody>
              {content.verification_runs.map((run) => (
                <tr key={run.id}>
                  <td>
                    <code>{run.id}</code>
                  </td>
                  <td>
                    <code>{run.artifact_version_id}</code>
                  </td>
                  <td>
                    <StatusChip tone={verificationTone(run.result)}>{run.result}</StatusChip>
                  </td>
                  <td className="small">
                    {run.check_set_id} · rev {run.check_set_revision}
                  </td>
                  <td className="small">
                    {run.completed_at ?? <span className="muted">not completed</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Human decisions</h2>
      {content.human_decisions.length === 0 ? (
        <div className="card">
          <p className="small muted">No human decisions recorded.</p>
        </div>
      ) : (
        <div className="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>Decision</th>
                <th>Reviewer</th>
                <th>Reason</th>
                <th>Recorded</th>
                <th>Version id</th>
              </tr>
            </thead>
            <tbody>
              {content.human_decisions.map((decision) => (
                <tr key={decision.acceptance_decision_id}>
                  <td>
                    <StatusChip tone={decisionTone(decision.decision)}>
                      {decision.decision}
                    </StatusChip>
                  </td>
                  <td className="small">
                    {decision.reviewer_display_name ?? "unknown reviewer"}
                    <br />
                    <code className="muted">{decision.reviewer_principal_id}</code>
                  </td>
                  <td className="small">{decision.reason}</td>
                  <td className="small">{decision.created_at}</td>
                  <td>
                    <code>{decision.artifact_version_id}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Limitations</h2>
      <div className="card">
        {content.limitations.length === 0 ? (
          <p className="small muted">No limitations recorded.</p>
        ) : (
          <ul className="small">
            {content.limitations.map((limitation, index) => (
              <li key={`${index}-${limitation}`}>{limitation}</li>
            ))}
          </ul>
        )}
        <p className="small muted">{content.disclaimer}</p>
      </div>

      <p className="small muted">
        <Link href={`/goals/${goalId}`}>← Back to Goal Space</Link>
      </p>
    </div>
  );
}
