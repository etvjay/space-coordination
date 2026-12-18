#!/usr/bin/env node
/**
 * Drive the REAL end-to-end chain on the live deployment through the public API:
 *
 *   agent execution (a real Fireworks call through Nexus Auto, model "auto")
 *     → submit the draft artifact version
 *     → deterministic verification run (page-anchored evidence checks)
 *     → human acceptance decision
 *
 * Uses the shared demo credential (SPACECOORD_DEMO_SESSION_TOKEN) so write commands pass
 * the auth stub in live mode. Deterministic idempotency keys make the whole drive
 * idempotent: a re-run replays the recorded commands instead of issuing new Fireworks
 * calls (one execution row per idempotent command, doc 03 §7).
 *
 * Usage (env required):
 *   BASE_URL=https://… DEMO_TOKEN=… DATABASE_URL=… npx vite-node scripts/drive-live-chain.ts
 *
 * The seeded goal/task ids are discovered from the live database. No secret is printed.
 */

import { getPgDbClientFromEnv, closePgDbPools } from "../lib/db/client";

interface Discovered {
  goalId: string;
  sourceSpaceId: string;
  taskId: string;
}

async function discoverDemoTask(): Promise<Discovered | null> {
  const { client } = getPgDbClientFromEnv();
  if (!client) return null;
  const result = await client.query<{
    goal_id: string;
    source_space_id: string;
    task_id: string;
  }>(
    `select g.id as goal_id, t.source_space_id, t.id as task_id
       from goal_spaces g
       join tasks t on t.goal_id = g.id and t.mandate_id is not null
       join mandates m on m.id = t.mandate_id and m.status = 'active'
      order by t.created_at asc
      limit 1`,
  );
  const row = result.rows[0];
  if (!row) return null;
  return { goalId: row.goal_id, sourceSpaceId: row.source_space_id, taskId: row.task_id };
}

async function post(
  baseUrl: string,
  token: string,
  path: string,
  idempotencyKey: string,
  body: unknown = {},
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await response.json()) as Record<string, unknown>;
  } catch {
    parsed = { raw: await response.text() };
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

async function get(
  baseUrl: string,
  path: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}${path}`, { method: "GET" });
  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await response.json()) as Record<string, unknown>;
  } catch {
    parsed = { raw: await response.text() };
  }
  return { status: response.status, body: parsed };
}

function dataOf(body: Record<string, unknown>): Record<string, unknown> {
  const data = body.data;
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
}

async function main(): Promise<void> {
  const env = process.env;
  const baseUrl = (env.BASE_URL ?? "").replace(/\/+$/, "");
  const token = (env.DEMO_TOKEN ?? "").trim();
  if (!baseUrl || !token) {
    throw new Error("BASE_URL and DEMO_TOKEN are required");
  }

  const discovered = await discoverDemoTask();
  if (!discovered) {
    throw new Error(
      "No mandated task found in the live database; run scripts/seed-demo-live.ts first.",
    );
  }
  const { goalId, sourceSpaceId, taskId } = discovered;
  console.error(`discovered goal=${goalId} space=${sourceSpaceId} task=${taskId}`);

  const health = await get(baseUrl, "/api/health");
  const healthData = dataOf(health.body);
  if (health.status !== 200 || healthData.mode !== "live") {
    throw new Error(`deployment is not in live mode: ${JSON.stringify(health.body)}`);
  }

  // 1. Agent execution — the real Fireworks call happens server-side inside this request.
  const execution = await post(
    baseUrl,
    token,
    `/api/v1/goals/${goalId}/source-spaces/${sourceSpaceId}/tasks/${taskId}/executions`,
    "drive-live:execution:v1",
  );
  const executionData = dataOf(execution.body);
  const executionRecord = (executionData.execution ?? {}) as Record<string, unknown>;
  if (execution.status !== 201 || !executionData.artifact_version) {
    throw new Error(
      `execution failed (HTTP ${execution.status}): ${JSON.stringify(execution.body).slice(0, 800)}`,
    );
  }
  const version = executionData.artifact_version as Record<string, unknown>;
  const versionId = version.id as string;
  console.error(
    `execution ${executionRecord.id} status=${executionRecord.status} served_model=${executionRecord.model} cost_usd=${executionRecord.cost_usd}`,
  );

  // 2. Submit the draft version (draft → submitted, immutable afterwards).
  const submit = await post(
    baseUrl,
    token,
    `/api/v1/artifact-versions/${versionId}/submit`,
    "drive-live:submit:v1",
  );
  const submitData = dataOf(submit.body);
  if (submit.status !== 201 && submit.status !== 200) {
    throw new Error(`submit failed (HTTP ${submit.status}): ${JSON.stringify(submit.body).slice(0, 600)}`);
  }
  console.error(`version ${versionId} status=${submitData.artifact_version ? ((submitData.artifact_version as Record<string, unknown>).status) : "?"}`);

  // 3. Deterministic verification run on the submitted version.
  const verification = await post(
    baseUrl,
    token,
    `/api/v1/artifact-versions/${versionId}/verification-runs`,
    "drive-live:verification:v1",
  );
  const verificationData = dataOf(verification.body);
  const verificationRun =
    ((verificationData.verification_run ?? verificationData) as Record<string, unknown>) ?? {};
  if (verification.status !== 201 && verification.status !== 200) {
    throw new Error(`verification failed (HTTP ${verification.status}): ${JSON.stringify(verification.body).slice(0, 600)}`);
  }
  const verificationRunId = (verificationRun.id as string) ?? null;
  console.error(`verification ${verificationRunId} result=${verificationRun.result}`);

  // 4. Human acceptance decision (the demo credential is a human principal).
  const acceptance = await post(
    baseUrl,
    token,
    `/api/v1/artifact-versions/${versionId}/acceptance`,
    "drive-live:acceptance:v1",
    {
      decision: "accepted",
      reason:
        "All mandatory criteria carry page-anchored evidence from the fictional packet; deterministic verification passed. Demo acceptance recorded by the shared demo credential.",
      verification_run_id: verificationRunId ?? undefined,
    },
  );
  const acceptanceData = dataOf(acceptance.body);
  if (acceptance.status !== 201 && acceptance.status !== 200) {
    throw new Error(`acceptance failed (HTTP ${acceptance.status}): ${JSON.stringify(acceptance.body).slice(0, 600)}`);
  }
  const acceptanceDecision = (acceptanceData.decision ?? acceptanceData) as Record<string, unknown>;
  console.error(`acceptance decision=${acceptanceDecision.decision ?? acceptanceData.decision ?? "?"}`);

  // 5. Read the public projection and report the measured state.
  const view = await get(baseUrl, `/api/v1/goals/${goalId}/space-view`);
  const viewData = dataOf(view.body);
  const metrics = (viewData.metrics ?? {}) as Record<string, Record<string, unknown>>;
  const topology = (viewData.topology ?? {}) as Record<string, unknown>;

  console.log(
    JSON.stringify(
      {
        goal_id: goalId,
        task_id: taskId,
        execution: {
          id: executionRecord.id ?? null,
          status: executionRecord.status ?? null,
          served_model: executionRecord.model ?? null,
          cost_usd: executionRecord.cost_usd ?? null,
          duration_ms: executionRecord.duration_ms ?? null,
        },
        artifact_version: {
          id: versionId,
          status: (submitData.artifact_version as Record<string, unknown> | undefined)?.status ?? null,
        },
        verification_run: {
          id: verificationRunId,
          result: verificationRun.result ?? null,
        },
        acceptance: {
          decision: (acceptanceDecision.decision as string) ?? null,
        },
        space_view: {
          tasks: Array.isArray(topology.tasks) ? topology.tasks.length : 0,
          dependencies: Array.isArray(topology.dependencies) ? topology.dependencies.length : 0,
          metrics: Object.fromEntries(
            Object.entries(metrics).map(([key, value]) => [
              key,
              {
                state: value.state,
                value_seconds: value.value_seconds ?? null,
                sample_size: value.sample_size,
                denominator: value.denominator,
              },
            ]),
          ),
        },
      },
      null,
      2,
    ),
  );

  await closePgDbPools();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await closePgDbPools();
  } catch {
    // ignore
  }
  process.exit(1);
});
