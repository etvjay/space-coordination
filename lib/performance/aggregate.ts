/**
 * Goal performance — who did what on this Goal Space, and how it turned out.
 *
 * The Space View answers "what is the state of the work". This answers the question an owner
 * asks next: which agent principal and which human principal did what, inside which scope
 * (the whole goal, or one Source Space), and with what outcome.
 *
 * Every number is computed from stored rows; nothing is estimated. Definitions, stated once:
 *
 *   executions.total          rows in `executions` for this goal whose principal is the agent
 *   executions.success_rate   completed / (completed + failed + timed_out + canceled); null when
 *                             the agent has no finished execution yet (never 0 for "no data")
 *   executions.avg_duration_ms mean of recorded duration_ms over executions that recorded one
 *   executions.total_cost_usd  sum of provider-reported `cost_usd` recorded on execution.completed
 *                             events (never recomputed from tokens)
 *   artifacts.versions_produced  artifact versions whose execution_id is one of the agent's
 *                             executions
 *   artifacts.acceptance_rate    accepted / (accepted + revision_requested + rejected) over those
 *                             versions; null when no human has decided any of them
 *   artifacts.pending_review     versions still draft / submitted / under_review
 *   humans.commands.total        domain events whose actor is that human principal on this goal
 *   humans.acceptance_decisions  rows in acceptance_decisions where reviewer = that human
 *
 * Agents act only through mandates (their scope is the union of their mandates' Source Spaces);
 * humans act through memberships (their scope is the goal when source_space_id is null, else
 * the one Source Space). Both are reported with the scope they actually held.
 */

import type {
  GoalPerformance,
  GoalPerformanceAgent,
  GoalPerformanceHuman,
  PerformanceInput,
} from "../store/types";

const FINISHED_FAILED = new Set(["failed", "timed_out", "canceled"]);

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function latestIso(values: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const value of values) {
    if (typeof value !== "string" || value === "") continue;
    if (best === null || value > best) best = value;
  }
  return best;
}

export function aggregatePerformance(input: PerformanceInput): GoalPerformance {
  const spaceName = new Map(input.sourceSpaces.map((space) => [space.id, space.name]));
  const principalName = new Map(input.principals.map((p) => [p.id, p.display_name]));

  const agentIds = new Set<string>();
  for (const mandate of input.mandates) agentIds.add(mandate.subject_principal_id);
  for (const principal of input.principals) {
    if (principal.principal_type === "agent" && principalName.has(principal.id)) {
      // An agent principal created in the org but never mandated on this goal did nothing here;
      // it is still listed with zero activity so the roster is not silently partial.
      if (input.mandates.some((m) => m.subject_principal_id === principal.id)) {
        agentIds.add(principal.id);
      }
    }
  }

  const agents: GoalPerformanceAgent[] = [];
  for (const agentId of [...agentIds].sort()) {
    const mandates = input.mandates.filter((m) => m.subject_principal_id === agentId);
    const spaceIds = [...new Set(mandates.map((m) => m.source_space_id))];
    const executions = input.executions.filter((e) => e.principal_id === agentId);
    const completed = executions.filter((e) => e.status === "completed").length;
    const failed = executions.filter((e) => FINISHED_FAILED.has(e.status)).length;
    const finished = completed + failed;
    const durations = executions
      .map((e) => e.duration_ms)
      .filter((d): d is number => typeof d === "number" && Number.isFinite(d));
    const cost = executions.reduce((sum, e) => sum + (e.cost_usd ?? 0), 0);
    const tokensIn = executions.reduce((sum, e) => sum + (e.input_tokens ?? 0), 0);
    const tokensOut = executions.reduce((sum, e) => sum + (e.output_tokens ?? 0), 0);
    const models = [
      ...new Set(executions.map((e) => e.model).filter((m): m is string => typeof m === "string" && m !== "")),
    ].sort();
    const runtimes = [
      ...new Set(
        executions
          .map((e) => e.runtime_id)
          .filter((r): r is string => typeof r === "string" && r !== ""),
      ),
    ].sort();

    const executionIds = new Set(executions.map((e) => e.id));
    const versions = input.versions.filter(
      (v) => v.execution_id !== null && executionIds.has(v.execution_id),
    );
    const versionIds = new Set(versions.map((v) => v.id));
    const accepted = versions.filter((v) => v.status === "accepted").length;
    const revisionRequested = versions.filter((v) => v.status === "revision_requested").length;
    const rejected = versions.filter((v) => v.status === "rejected").length;
    const decided = accepted + revisionRequested + rejected;
    const pending = versions.filter(
      (v) => v.status === "draft" || v.status === "submitted" || v.status === "under_review",
    ).length;
    const anchors = input.evidence.filter((row) => versionIds.has(row.artifact_version_id)).length;

    agents.push({
      principal_id: agentId,
      display_name: principalName.get(agentId) ?? agentId,
      scope: {
        source_space_ids: spaceIds,
        source_space_names: spaceIds.map((id) => spaceName.get(id) ?? id),
        mandates_total: mandates.length,
        mandates_active: mandates.filter((m) => m.status === "active").length,
      },
      executions: {
        total: executions.length,
        completed,
        failed,
        success_rate: finished === 0 ? null : round4(completed / finished),
        avg_duration_ms:
          durations.length === 0
            ? null
            : Math.round(durations.reduce((sum, d) => sum + d, 0) / durations.length),
        total_cost_usd: round4(cost),
        total_input_tokens: tokensIn,
        total_output_tokens: tokensOut,
        models_served: models,
        runtimes_served: runtimes,
      },
      artifacts: {
        versions_produced: versions.length,
        accepted,
        revision_requested: revisionRequested,
        rejected,
        pending_review: pending,
        acceptance_rate: decided === 0 ? null : round4(accepted / decided),
      },
      evidence_anchors_recorded: anchors,
      last_active_at: latestIso([
        ...executions.map((e) => e.finished_at ?? e.created_at),
        ...versions.map((v) => v.created_at),
      ]),
    });
  }

  // ---- humans -------------------------------------------------------------
  const humanIds = new Set<string>();
  for (const membership of input.memberships) humanIds.add(membership.principal_id);
  for (const event of input.events) {
    if (event.actor_type === "human" && event.actor_principal_id !== null) {
      humanIds.add(event.actor_principal_id);
    }
  }
  for (const decision of input.acceptances) humanIds.add(decision.reviewer_principal_id);

  const humans: GoalPerformanceHuman[] = [];
  for (const humanId of [...humanIds].sort()) {
    const memberships = input.memberships.filter((m) => m.principal_id === humanId);
    const events = input.events.filter(
      (e) => e.actor_principal_id === humanId && e.actor_type === "human",
    );
    const byType: Record<string, number> = {};
    for (const event of events) byType[event.event_type] = (byType[event.event_type] ?? 0) + 1;
    const decisions = input.acceptances.filter((d) => d.reviewer_principal_id === humanId);
    const accepted = decisions.filter((d) => d.decision === "accepted").length;
    const revisionRequested = decisions.filter((d) => d.decision === "revision_requested").length;
    const rejected = decisions.filter((d) => d.decision === "rejected").length;

    humans.push({
      principal_id: humanId,
      display_name: principalName.get(humanId) ?? humanId,
      roles: memberships.map((m) => ({
        role: m.role,
        scope: m.source_space_id === null ? "goal" : "source_space",
        source_space_id: m.source_space_id,
        source_space_name: m.source_space_id === null ? null : spaceName.get(m.source_space_id) ?? m.source_space_id,
        status: m.status,
      })),
      commands: { total: events.length, by_type: byType },
      acceptance_decisions: {
        accepted,
        revision_requested: revisionRequested,
        rejected,
        total: decisions.length,
      },
      verifications_run: input.verificationRuns.filter(
        (v) => v.created_by_principal_id === humanId,
      ).length,
      documents_uploaded: input.documents.filter(
        (d) => d.uploaded_by_principal_id === humanId,
      ).length,
      last_active_at: latestIso([
        ...events.map((e) => e.occurred_at),
        ...decisions.map((d) => d.created_at),
      ]),
    });
  }

  const totalCost = input.executions.reduce((sum, e) => sum + (e.cost_usd ?? 0), 0);
  const acceptedVersions = input.versions.filter((v) => v.status === "accepted").length;

  return {
    goal_id: input.goalId,
    generated_at: input.generatedAt,
    backend: input.backend,
    simulated: input.simulated,
    note:
      "Performance is computed from stored rows only (executions, artifact versions, acceptance decisions, " +
      "verification runs, memberships, mandates, domain events). Rates are ratios over their stated denominator " +
      "and are null when no finished item exists — never zero for missing data. A high acceptance rate is a " +
      "human decision record, not a quality score; verification never sets acceptance.",
    agents,
    humans,
    totals: {
      executions: input.executions.length,
      total_cost_usd: round4(totalCost),
      artifact_versions: input.versions.length,
      accepted_versions: acceptedVersions,
    },
  };
}
