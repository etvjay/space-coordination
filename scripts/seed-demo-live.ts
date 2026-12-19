#!/usr/bin/env node
/**
 * Seed the LIVE demo world into Postgres + Supabase Storage.
 *
 * Fictional scenario: "Evaluate Northstar Data Systems" (see demo-fixtures/).
 * Everything here is FICTIONAL demonstration material, clearly labelled as such in the
 * fixtures and in the seeded goal's constraints.
 *
 * Idempotent: fixed organization/principal ids (ON CONFLICT DO NOTHING), deterministic
 * idempotency keys per step (replays return the original stored response), documents
 * deduped per goal + content sha256, extraction idempotent per document.
 *
 * Usage (env must provide DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL,
 * SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET):
 *   npx vite-node scripts/seed-demo-live.ts
 */

import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { liveStore } from "../lib/store/live-store";
import { closePgDbPools, getPgDbClientFromEnv } from "../lib/db/client";
import { ingestDocument } from "../lib/ingest/pipeline";
import { buildDocumentStorageKey } from "../lib/storage/keys";
import { createSupabaseStorage } from "../lib/storage";
import { asExecutionStore, DEMO_RUN_TASK_TITLE, type CommandContext } from "../lib/store/types";

const ORG_ID = "10000000-0000-4000-8000-000000000001";
const OWNER_ID = "10000000-0000-4000-8000-000000000011";
const AGENT_ID = "10000000-0000-4000-8000-000000000012";

function ctx(key: string): CommandContext {
  return {
    principalId: OWNER_ID,
    organizationId: ORG_ID,
    simulated: false,
    idempotencyKey: key,
    traceId: randomUUID(),
  };
}

async function main(): Promise<void> {
  const env = process.env;
  const dbRes = getPgDbClientFromEnv(env);
  if (!dbRes.client) throw new Error("DATABASE_URL is required");
  const db = dbRes.client;

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const bucket = env.SUPABASE_STORAGE_BUCKET?.trim() || "documents";
  if (!supabaseUrl || !serviceKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  }
  const storage = createSupabaseStorage({ url: supabaseUrl, serviceKey, bucket });

  // 1. Organization + principals (fixed ids; safe to re-run).
  await db.query(
    "insert into organizations (id, name, slug) values ($1, $2, $3) on conflict (id) do nothing",
    [ORG_ID, "SpaceCoord Demo Org", "spacecoord-demo"],
  );
  await db.query(
    `insert into principals (id, organization_id, principal_type, display_name, auth_user_id)
     values ($1, $2, 'human', $3, $4) on conflict (id) do nothing`,
    [OWNER_ID, ORG_ID, "Demo Owner", "10000000-0000-4000-8000-000000000099"],
  );
  await db.query(
    `insert into principals (id, organization_id, principal_type, display_name)
     values ($1, $2, 'agent', $3) on conflict (id) do nothing`,
    [AGENT_ID, ORG_ID, "Due Diligence Agent"],
  );

  // 2. Goal Space.
  const goalResult = await liveStore.createGoal(
    {
      title: "Evaluate Northstar Data Systems",
      objective:
        "Prepare an evidence-backed vendor assessment for the stated business use, using only the supplied fictional vendor packet.",
      constraints: [
        "Fictional demonstration material: Northstar Data Systems is not a real vendor.",
        "Use only the supplied fictional vendor packet.",
      ],
      definition_of_done: [
        { id: "retention_deletion", title: "Data retention and deletion", mandatory: true },
        { id: "subprocessors", title: "Subprocessor disclosure", mandatory: true },
        { id: "incident_notice", title: "Incident notification terms", mandatory: true },
      ],
    },
    ctx("seed-live:goal:v1"),
  );
  const goalId = goalResult.data.id;

  // 3. Source Spaces: one parent space and three child review spaces.
  const due = (
    await liveStore.createSourceSpace(
      goalId,
      {
        name: "Due Diligence",
        purpose: "Extract vendor facts and source evidence from the supplied packet.",
        responsibility_statement: "Identify supported, missing and conflicting evidence.",
      },
      ctx("seed-live:space:due-diligence:v1"),
    )
  ).data;

  const security = (
    await liveStore.createSourceSpace(
      goalId,
      {
        name: "Security and Privacy Review",
        purpose: "Review the vendor packet for security, privacy and operational risks.",
        responsibility_statement: "Raise explicit requests for missing evidence.",
        parent_space_id: due.id,
      },
      ctx("seed-live:space:security-privacy:v1"),
    )
  ).data;

  const subprocessors = (
    await liveStore.createSourceSpace(
      goalId,
      {
        name: "Subprocessor Audit",
        purpose: "Enumerate subprocessors and processing locations from the register.",
        responsibility_statement: "Flag every subprocessor not covered by the terms.",
        parent_space_id: due.id,
      },
      ctx("seed-live:space:subprocessor-audit:v1"),
    )
  ).data;

  const dossier = (
    await liveStore.createSourceSpace(
      goalId,
      {
        name: "Decision Dossier",
        purpose: "Assemble the decision dossier from verified evidence only.",
        responsibility_statement: "Accept nothing without a source-anchored trace.",
        parent_space_id: due.id,
      },
      ctx("seed-live:space:decision-dossier:v1"),
    )
  ).data;

  // 4. Coordination requests (cross-space, requester != target).
  const requests = [
    {
      key: "seed-live:req:incident-notice:v1",
      input: {
        goal_id: goalId,
        requester_space_id: dossier.id,
        target_space_id: security.id,
        type: "input_required" as const,
        title: "Incident notification terms: confirm the notice window",
        description:
          "Confirm from the vendor packet whether incident notice is within 72 hours and cite the exact page.",
        required_output: { criterion: "incident_notice", format: "evidence quote" },
        linked_objects: { criterion_id: "incident_notice" },
      },
    },
    {
      key: "seed-live:req:subprocessor-register:v1",
      input: {
        goal_id: goalId,
        requester_space_id: dossier.id,
        target_space_id: subprocessors.id,
        type: "artifact_request" as const,
        title: "Subprocessor register: locations per subprocessor",
        description: "Enumerate each subprocessor with its processing location from the register.",
        required_output: { criterion: "subprocessors", format: "artifact extract" },
        linked_objects: { criterion_id: "subprocessors" },
      },
    },
    {
      key: "seed-live:req:retention-scope:v1",
      input: {
        goal_id: goalId,
        requester_space_id: security.id,
        target_space_id: due.id,
        type: "clarification" as const,
        title: "Retention scope: backups vs production systems",
        description:
          "Clarify whether the deletion addendum covers backup copies or only active production systems.",
        required_output: { criterion: "retention_deletion", format: "clarification note" },
        linked_objects: { criterion_id: "retention_deletion" },
      },
    },
  ];
  const requestIds: string[] = [];
  const requestRecords: Array<{ id: string; title: string }> = [];
  for (const r of requests) {
    const res = await liveStore.createCoordinationRequest(r.input, ctx(r.key));
    requestIds.push(res.data.id);
    requestRecords.push({ id: res.data.id, title: r.input.title });
  }

  // 4b. Coordination lifecycle: acknowledge one request immediately (so acknowledgement
  //     latency is real and small), respond+resolve another (a resolved request with a
  //     response row), and leave the incident-notice request OPEN (the blocked-task story).
  const incidentNotice = requestRecords[0]!.id; // "Incident notification terms: confirm the notice window" — stays open
  const subprocessorRegister = requestRecords[1]!.id; // "Subprocessor register: locations per subprocessor"
  const retentionScope = requestRecords[2]!.id; // "Retention scope: backups vs production systems"

  await liveStore.acknowledgeCoordinationRequest(
    retentionScope,
    ctx("seed-live:req:retention-scope:ack:v1"),
  );
  await liveStore.respondToCoordinationRequest(
    subprocessorRegister,
    {
      response_text:
        "Register extract: three subprocessors (Meridian Analytics, EU; Cold Harbor Storage, US-East; Lantern Mail, EU) with processing locations, taken from the fictional register.",
      resolve: true,
    },
    ctx("seed-live:req:subprocessor-register:respond:v1"),
  );

  // 4c. Mandate for the agent principal on the Due Diligence space (doc 03: mandate.issue).
  const mandate = (
    await liveStore.createMandate(
      goalId,
      due.id,
      {
        subject_principal_id: AGENT_ID,
        scope_json: {
          summary:
            "Extract vendor facts from the supplied fictional packet and draft the due diligence findings with page-anchored evidence.",
        },
        allowed_operations: [
          "task.read",
          "task.execute",
          "artifact.create",
          "artifact.submit",
          "coordination.create",
        ],
        allowed_models: ["auto"],
      },
      ctx("seed-live:mandate:due-diligence:v1"),
    )
  ).data;

  // 4d. Tasks: one mandated agent task in Due Diligence, review tasks per space, and a
  //     dossier task that will be blocked by the open incident-notice request.
  const extractTask = (
    await liveStore.createTask(
      goalId,
      due.id,
      {
        title: "Extract vendor facts and draft due diligence findings",
        description:
          "Draft findings for every mandatory criterion, each backed by a quote from a cited packet page.",
        mandate_id: mandate.id,
        priority: "high",
        acceptance_criteria: [
          { id: "retention_deletion", title: "Data retention and deletion", mandatory: true },
          { id: "subprocessors", title: "Subprocessor disclosure", mandatory: true },
          { id: "incident_notice", title: "Incident notification terms", mandatory: true },
        ],
      },
      ctx("seed-live:task:extract-findings:v1"),
    )
  ).data;

  const securityTask = (
    await liveStore.createTask(
      goalId,
      security.id,
      {
        title: "Review security summary for incident notification terms",
        description: "Confirm the 72-hour notice window from the fictional security summary.",
        priority: "normal",
      },
      ctx("seed-live:task:security-review:v1"),
    )
  ).data;

  const subprocessorTask = (
    await liveStore.createTask(
      goalId,
      subprocessors.id,
      {
        title: "Enumerate subprocessors and processing locations",
        description: "List every subprocessor from the fictional register with its location.",
        priority: "normal",
      },
      ctx("seed-live:task:subprocessor-audit:v1"),
    )
  ).data;

  const dossierTask = (
    await liveStore.createTask(
      goalId,
      dossier.id,
      {
        title: "Assemble the decision dossier",
        description:
          "Blocked until the incident notification terms are confirmed by the Security and Privacy Review.",
        priority: "high",
      },
      ctx("seed-live:task:decision-dossier:v1"),
    )
  ).data;

  // 4e. Required dependency: the dossier task cannot proceed until the incident-notice
  //     request resolves. This leaves the task genuinely blocked (blocked_duration is real).
  const dossierDependency = (
    await liveStore.createDependency(
      goalId,
      {
        dependent_task_id: dossierTask.id,
        prerequisite_type: "coordination_request",
        prerequisite_id: incidentNotice,
        dependency_kind: "required",
      },
      ctx("seed-live:dep:dossier-incident-notice:v1"),
    )
  ).data;

  // 4f. Stage the agent task to "ready" through the real task state machine (doc 02 §6:
  //     draft → ready). There is no longer a direct SQL shortcut: the transition command
  //     is the only writer of task status here. A replay finds the task already ready and
  //     skips.
  const execStore = asExecutionStore(liveStore);
  const currentTask = execStore ? await execStore.getTask(goalId, due.id, extractTask.id) : null;
  if (currentTask && currentTask.status === "draft") {
    await liveStore.transitionTask(
      extractTask.id,
      { status: "ready" },
      ctx("seed-live:task:extract-findings:ready:v1"),
    );
  }

  // 4f-bis. Public demo task: the marker task (title = DEMO_RUN_TASK_TITLE) the public
  //        demo-run command executes. Idempotent: created only when no task with that title
  //        exists in the goal; then advanced draft → ready through the real task state
  //        machine (same mandate as the agent task; empty acceptance_criteria so the
  //        execution uses the goal rubric).
  const existingDemoTask = await liveStore.getDemoRunTask(goalId);
  const demoTask =
    existingDemoTask ??
    (
      await liveStore.createTask(
        goalId,
        due.id,
        {
          title: DEMO_RUN_TASK_TITLE,
          description:
            "Public demo action: a real Fireworks Nexus Auto execution with deterministic verification; never auto-accepted.",
          mandate_id: mandate.id,
          acceptance_criteria: [],
          priority: "normal",
        },
        ctx("seed-live:task:demo-run:v1"),
      )
    ).data;
  if (demoTask.status === "draft") {
    await liveStore.transitionTask(
      demoTask.id,
      { status: "ready" },
      ctx("seed-live:task:demo-run:ready:v1"),
    );
  }

  // 4g. Owner membership for the demo owner: the capability source for Supabase Auth
  //     sessions (role owner → wildcard). Idempotent: inserted only when absent.
  await db.query(
    `insert into memberships (organization_id, goal_id, source_space_id, principal_id, role, status, granted_by_principal_id)
     select $1, $2, null, $3, 'owner', 'active', $3
     where not exists (
       select 1 from memberships
        where goal_id = $2 and principal_id = $3 and role = 'owner' and status = 'active'
     )`,
    [ORG_ID, goalId, OWNER_ID],
  );


  // 5. Documents: upload the five fictional PDFs into Supabase Storage, create the rows,
  //    then run the real extraction pipeline (unpdf) so pages exist for evidence checks.
  const pdfDir = join(process.cwd(), "demo-fixtures", "pdf");
  const pdfFiles = readdirSync(pdfDir)
    .filter((f) => f.toLowerCase().endsWith(".pdf"))
    .sort();
  const docs: Array<Record<string, unknown>> = [];
  for (const file of pdfFiles) {
    const bytes = readFileSync(join(pdfDir, file));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const storageKey = buildDocumentStorageKey("supabase", {
      organizationId: ORG_ID,
      goalId,
      sha256,
      bucket,
    });
    await storage.put(storageKey, new Uint8Array(bytes), "application/pdf");
    const docResult = await liveStore.createDocument(
      goalId,
      {
        source_space_id: due.id,
        original_filename: file,
        content_type: "application/pdf",
        byte_size: bytes.length,
        storage_key: storageKey,
        content_sha256: sha256,
      },
      ctx(`seed-live:doc:${sha256}`),
    );
    const outcome = await ingestDocument({ store: liveStore, storage }, docResult.data.id);
    docs.push({
      id: docResult.data.id,
      file,
      extraction: outcome.status,
      pages: outcome.status === "completed" ? outcome.page_count : 0,
    });
  }

  // 6. Summary (ids and counts only — no secrets).
  const view = await liveStore.getSpaceView(goalId);
  const summaryTasks = [extractTask, securityTask, subprocessorTask, dossierTask].map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    space: t.source_space_id === due.id ? "Due Diligence"
      : t.source_space_id === security.id ? "Security and Privacy Review"
      : t.source_space_id === subprocessors.id ? "Subprocessor Audit"
      : "Decision Dossier",
  }));
  console.log(
    JSON.stringify(
      {
        goal_id: goalId,
        spaces: [due, security, subprocessors, dossier].map((s) => ({ id: s.id, name: s.name })),
        requests: requestRecords,
        request_states: {
          incident_notice_open: incidentNotice,
          subprocessor_register_resolved: subprocessorRegister,
          retention_scope_acknowledged: retentionScope,
        },
        mandate: { id: mandate.id, subject: AGENT_ID, space: due.id },
        tasks: summaryTasks,
        agent_task: extractTask.id,
        demo_task: demoTask.id,
        blocked_task: dossierTask.id,
        blocked_by_dependency: dossierDependency.id,
        documents: docs,
        event_cursor: view?.event_cursor ?? null,
        public_view_path: `/view/${goalId}`,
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
