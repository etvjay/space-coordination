#!/usr/bin/env node
/**
 * Seed a REAL-document vendor evaluation into the live demo organization.
 *
 * Case: "Evaluate Pegasystems Pega Cloud — public DPA"
 * Document: Pegasystems, Inc. "Data Processing Addendum" (Revised August 2024), publicly
 * published at the URL recorded in demo-fixtures/real-vendor-case.json (with sha256 and
 * byte size). Nothing in this case is invented: the vendor, the document and the quotes are
 * the vendor's own published words. The only synthetic part is the evaluation rubric.
 *
 * The earlier Northstar Data Systems packet (scripts/seed-demo-live.ts) is a synthetic
 * fixture and stays as test/demo scaffolding; this script is the real-document case.
 *
 * Idempotent: deterministic idempotency keys, documents deduped per goal + content sha256.
 *
 * Usage (env must provide DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL,
 * SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET):
 *   npx vite-node scripts/seed-real-vendor-live.ts
 */

import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { liveStore } from "../lib/store/live-store";
import { closePgDbPools, getPgDbClientFromEnv } from "../lib/db/client";
import { ingestDocument } from "../lib/ingest/pipeline";
import { buildDocumentStorageKey } from "../lib/storage/keys";
import { createSupabaseStorage } from "../lib/storage";
import { DEMO_RUN_TASK_TITLE, type CommandContext } from "../lib/store/types";

const ORG_ID = "10000000-0000-4000-8000-000000000001";
const OWNER_ID = "10000000-0000-4000-8000-000000000011";
const AGENT_ID = "10000000-0000-4000-8000-000000000012";

const CASE_PATH = join(process.cwd(), "demo-fixtures", "real-vendor-case.json");

interface RealVendorCase {
  vendor: string;
  document_title: string;
  document_date: string;
  pdf_file: string;
  sha256: string;
  byte_size: number;
  page_count: number;
  source_url: string;
  retrieved_at: string;
  criteria: Array<{ id: string; title: string; mandatory: boolean }>;
}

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

  const realCase = JSON.parse(readFileSync(CASE_PATH, "utf8")) as RealVendorCase;
  const pdfPath = join(process.cwd(), "demo-fixtures", "pdf", realCase.pdf_file);
  const bytes = readFileSync(pdfPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== realCase.sha256) {
    throw new Error(
      `PDF sha256 mismatch: file ${sha256} != manifest ${realCase.sha256} (refusing to seed an unverified document)`,
    );
  }

  // 1. Demo organization and principals (fixed ids; safe to re-run).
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
      title: `Evaluate ${realCase.vendor} — public DPA`,
      objective:
        "Assess the vendor's publicly published Data Processing Addendum against three due diligence criteria, quoting the cited page for every claim.",
      constraints: [
        `Real, publicly published document: ${realCase.vendor}, "${realCase.document_title}" (${realCase.document_date}). Source URL, sha256 and byte size are recorded in demo-fixtures/real-vendor-case.json.`,
        "Evidence must be quoted verbatim from the cited page of the published document.",
        "A quote proves only that the vendor's document says it; it does not prove the practice is true in operation.",
      ],
      definition_of_done: realCase.criteria,
    },
    ctx("seed-real:goal:v1"),
  );
  const goalId = goalResult.data.id;

  // 3. Source Space.
  const due = (
    await liveStore.createSourceSpace(
      goalId,
      {
        name: "Due Diligence",
        purpose: "Extract vendor commitments from the published DPA and anchor each to a page.",
        responsibility_statement: "Identify supported, missing and stale evidence.",
      },
      ctx("seed-real:space:due-diligence:v1"),
    )
  ).data;

  // 4. Mandate for the agent principal.
  const mandate = (
    await liveStore.createMandate(
      goalId,
      due.id,
      {
        subject_principal_id: AGENT_ID,
        scope_json: {
          summary:
            "Extract commitments from the published DPA and draft findings with page-anchored quotes.",
          allowed_runtimes: ["fireworks-nexus"],
        },
        allowed_operations: ["task.read", "task.execute", "artifact.create", "artifact.submit"],
        allowed_models: ["auto"],
      },
      ctx("seed-real:mandate:v1"),
    )
  ).data;

  // 5. Task the public demo button can run, plus a human review task.
  const demoTask = (
    await liveStore.createTask(
      goalId,
      due.id,
      {
        title: DEMO_RUN_TASK_TITLE,
        description:
          "Draft findings for every mandatory criterion, each backed by a verbatim quote from the cited page of the published DPA.",
        mandate_id: mandate.id,
        priority: "high",
        acceptance_criteria: realCase.criteria,
      },
      ctx("seed-real:task:demo-run:v1"),
    )
  ).data;
  await liveStore.transitionTask(demoTask.id, { status: "ready" }, ctx("seed-real:task:demo-run:ready:v1"));

  const reviewTask = (
    await liveStore.createTask(
      goalId,
      due.id,
      {
        title: "Review the DPA for breach notification and residency terms",
        description: "Confirm the breach notification window and the data residency wording on the cited pages.",
        priority: "normal",
      },
      ctx("seed-real:task:review:v1"),
    )
  ).data;

  // 6. Upload + extract the real document.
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
      original_filename: realCase.pdf_file,
      content_type: "application/pdf",
      byte_size: bytes.length,
      storage_key: storageKey,
      content_sha256: sha256,
      document_date: realCase.document_date,
    },
    ctx(`seed-real:doc:${sha256}`),
  );
  const docId = docResult.data.id;
  const outcome = await ingestDocument({ store: liveStore, storage }, docId);

  console.log(
    JSON.stringify(
      {
        goal_id: goalId,
        source_space_id: due.id,
        mandate_id: mandate.id,
        demo_task_id: demoTask.id,
        review_task_id: reviewTask.id,
        document_id: docId,
        document_sha256: sha256,
        document_date: realCase.document_date,
        extraction: outcome.status,
        pages: outcome.status === "completed" ? outcome.page_count : 0,
        source_url: realCase.source_url,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePgDbPools();
  });
