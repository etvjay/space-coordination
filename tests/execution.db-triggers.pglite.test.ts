/**
 * Migration-level validation of the acceptance/verification/immutability rules the Phase-2
 * routes mirror, using Bedrock's PGlite harness (tests/helpers/pglite.ts, read-only) against
 * the REAL supabase/migrations/001_initial_schema.sql.
 *
 * The routes in lib/api/execution-handlers.ts enforce these rules BEFORE the database (e.g.
 * agent principals get 403 ACCEPTANCE_REVIEWER_NOT_HUMAN without a store write); this test
 * proves the database triggers enforce the same rules independently, so the route-level
 * enforcement is a mirror of the schema contract, not a substitute for it.
 *
 * NOTE on the beforeAll timeout: PGlite (in-process Postgres WASM) plus applying the full
 * migration takes well over the 10 s vitest default hookTimeout on this container (measured
 * ~60-90 s), which previously failed the whole file at collect time. The hook therefore
 * carries an explicit 300 s timeout; the individual tests are plain SQL and stay fast.
 */

import { beforeAll, afterAll, describe, expect, it } from "vitest";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_AGENT_ID,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";

const GOAL_ID = "00000000-0000-4000-8000-000000000201";
const SPACE_ID = "00000000-0000-4000-8000-000000000202";
const MANDATE_ID = "00000000-0000-4000-8000-000000000203";
const TASK_ID = "00000000-0000-4000-8000-000000000204";
const ARTIFACT_ID = "00000000-0000-4000-8000-000000000205";
const SUBMITTED_VERSION_ID = "00000000-0000-4000-8000-000000000206";
const DRAFT_VERSION_ID = "00000000-0000-4000-8000-000000000207";
const DOCUMENT_ID = "00000000-0000-4000-8000-000000000208";
const RUN_ID = "00000000-0000-4000-8000-000000000209";
/** A second SUBMITTED version of the same artifact (for cross-version run references). */
const OTHER_SUBMITTED_VERSION_ID = "00000000-0000-4000-8000-00000000020b";
const TRACE_ID = "00000000-0000-4000-8000-00000000020c";

let harness: PgliteHarness | undefined;

/** Runs a statement expected to fail and returns the driver error message. */
async function expectFailure(
  sql: string,
  params: unknown[],
  expectedFragment: string,
): Promise<string> {
  let message = "";
  try {
    await harness?.db.query(sql, params);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  expect(message).toContain(expectedFragment);
  return message;
}

beforeAll(async () => {
  harness = await createPgliteHarness();
  const db = harness.db;
  await seedBasePrincipals(db);
  await db.query(
    `insert into goal_spaces (id, organization_id, owner_principal_id, title, objective)
     values ($1, $2, $3, 'Evaluate Northstar Data Systems', 'Evidence-backed vendor assessment.')`,
    [GOAL_ID, TEST_ORG_ID, TEST_OWNER_ID],
  );
  await db.query(
    `insert into source_spaces (id, organization_id, goal_id, name, purpose, responsibility_statement, created_by_principal_id)
     values ($1, $2, $3, 'Due Diligence', 'Extract vendor facts.', 'Identify supported, missing and conflicting evidence.', $4)`,
    [SPACE_ID, TEST_ORG_ID, GOAL_ID, TEST_OWNER_ID],
  );
  await db.query(
    `insert into mandates (id, organization_id, goal_id, source_space_id, subject_principal_id, issued_by_principal_id)
     values ($1, $2, $3, $4, $5, $6)`,
    [MANDATE_ID, TEST_ORG_ID, GOAL_ID, SPACE_ID, TEST_AGENT_ID, TEST_OWNER_ID],
  );
  await db.query(
    `insert into tasks (id, organization_id, goal_id, source_space_id, title, mandate_id, created_by_principal_id)
     values ($1, $2, $3, $4, 'Due diligence findings', $5, $6)`,
    [TASK_ID, TEST_ORG_ID, GOAL_ID, SPACE_ID, MANDATE_ID, TEST_OWNER_ID],
  );
  await db.query(
    `insert into artifacts (id, organization_id, goal_id, source_space_id, task_id, name, artifact_type, created_by_principal_id)
     values ($1, $2, $3, $4, $5, 'Due diligence findings', 'due_diligence_findings', $6)`,
    [ARTIFACT_ID, TEST_ORG_ID, GOAL_ID, SPACE_ID, TASK_ID, TEST_OWNER_ID],
  );
  await db.query(
    `insert into artifact_versions (id, artifact_id, version_number, content_type, storage_key, content_sha256,
       created_by_principal_id, execution_id, status, submitted_at)
     values ($1, $2, 1, 'application/json', 'mock-memory:v1', $3, $4, null, 'submitted', now())`,
    [SUBMITTED_VERSION_ID, ARTIFACT_ID, "a".repeat(64), TEST_OWNER_ID],
  );
  await db.query(
    `insert into artifact_versions (id, artifact_id, version_number, content_type, storage_key, content_sha256,
       created_by_principal_id, execution_id, status)
     values ($1, $2, 2, 'application/json', 'mock-memory:v2', $3, $4, null, 'draft')`,
    [DRAFT_VERSION_ID, ARTIFACT_ID, "b".repeat(64), TEST_OWNER_ID],
  );
  await db.query(
    `insert into artifact_versions (id, artifact_id, version_number, content_type, storage_key, content_sha256,
       created_by_principal_id, execution_id, status, submitted_at)
     values ($1, $2, 3, 'application/json', 'mock-memory:v3', $3, $4, null, 'submitted', now())`,
    [OTHER_SUBMITTED_VERSION_ID, ARTIFACT_ID, "d".repeat(64), TEST_OWNER_ID],
  );
  await db.query(
    `insert into documents (id, organization_id, goal_id, original_filename, content_type, byte_size,
       storage_key, content_sha256, extraction_status, uploaded_by_principal_id)
     values ($1, $2, $3, '04-service-terms.pdf', 'application/pdf', 1000, 'mock-memory:doc', $4, 'completed', $5)`,
    [DOCUMENT_ID, TEST_ORG_ID, GOAL_ID, "c".repeat(64), TEST_OWNER_ID],
  );
  await db.query(
    `insert into document_pages (document_id, page_number, extracted_text)
     values ($1, 1, 'Page one text.')`,
    [DOCUMENT_ID],
  );
  await db.query(
    `insert into verification_runs (id, artifact_version_id, check_set_id, check_set_revision, result,
       findings, started_at, completed_at, created_by_principal_id)
     values ($1, $2, 'spacecoord-deterministic-evidence-checks', 'v1', 'passed', '[]'::jsonb, now(), now(), $3)`,
    [RUN_ID, SUBMITTED_VERSION_ID, TEST_OWNER_ID],
  );
  await db.query(
    `insert into domain_events (organization_id, goal_id, actor_principal_id, actor_type, event_type,
       aggregate_type, aggregate_id, trace_id, data, occurred_at)
     values ($1, $2, $3, 'human', 'goal.created', 'goal_space', $2, $4, '{}'::jsonb, now())`,
    [TEST_ORG_ID, GOAL_ID, TEST_OWNER_ID, TRACE_ID],
  );
}, 300_000);

afterAll(async () => {
  await harness?.close();
});

describe("migration 001 triggers (acceptance / verification / evidence)", () => {
  it("rejects an acceptance decision whose reviewer is an agent principal (ACCEPTANCE_REVIEWER_NOT_HUMAN)", async () => {
    await expectFailure(
      `insert into acceptance_decisions (artifact_version_id, decision, reviewer_principal_id, criteria_revision, reason)
       values ($1, 'accepted', $2, 'v1', 'The agent accepted its own findings.')`,
      [SUBMITTED_VERSION_ID, TEST_AGENT_ID],
      "ACCEPTANCE_REVIEWER_NOT_HUMAN",
    );
  });

  it("rejects an acceptance decision on a draft version (ACCEPTANCE_INVALID_STATE)", async () => {
    await expectFailure(
      `insert into acceptance_decisions (artifact_version_id, decision, reviewer_principal_id, criteria_revision, reason)
       values ($1, 'accepted', $2, 'v1', 'Attempt to accept a draft version.')`,
      [DRAFT_VERSION_ID, TEST_OWNER_ID],
      "ACCEPTANCE_INVALID_STATE",
    );
  });

  it("rejects an acceptance decision referencing another version's verification run (ACCEPTANCE_VERIFICATION_MISMATCH)", async () => {
    // The version must itself be acceptable (submitted) so the failure isolates the
    // run-ownership rule: RUN_ID belongs to SUBMITTED_VERSION_ID, not to version 3.
    await expectFailure(
      `insert into acceptance_decisions (artifact_version_id, decision, reviewer_principal_id, criteria_revision, reason, verification_run_id)
       values ($1, 'accepted', $2, 'v1', 'References a run of a different version.', $3)`,
      [OTHER_SUBMITTED_VERSION_ID, TEST_OWNER_ID, RUN_ID],
      "ACCEPTANCE_VERIFICATION_MISMATCH",
    );
  });

  it("accepts a human acceptance decision on a submitted version with its own verification run", async () => {
    const result = await harness?.db.query(
      `insert into acceptance_decisions (artifact_version_id, decision, reviewer_principal_id, criteria_revision, reason, verification_run_id)
       values ($1, 'accepted', $2, 'v1', 'Human reviewer checked the findings against the criteria.', $3)`,
      [SUBMITTED_VERSION_ID, TEST_OWNER_ID, RUN_ID],
    );
    expect(result?.rowCount).toBe(1);
  });

  it("rejects a verification run with completed_at before started_at", async () => {
    await expectFailure(
      `insert into verification_runs (id, artifact_version_id, check_set_id, check_set_revision, result,
         findings, started_at, completed_at, created_by_principal_id)
       values ($1, $2, 'check-set', 'v1', 'passed', '[]'::jsonb, now(), now() - interval '1 hour', $3)`,
      ["00000000-0000-4000-8000-00000000020a", SUBMITTED_VERSION_ID, TEST_OWNER_ID],
      "violates check constraint",
    );
  });

  it("stores an out-of-range-page evidence candidate (migration 002) while the document FK and positive-page check remain", async () => {
    // The Phase-2 routes store candidate evidence rows UNVALIDATED and let the verification
    // run record PAGE_OUT_OF_RANGE failures (docs/implementation/17 §9). Migration 002
    // (Captain decision) dropped ONLY the composite evidence_document_page_fk so the
    // database no longer blocks such rows; this test pins the post-002 state: the candidate
    // IS stored, evidence.document_id still must resolve to a real document, and a
    // non-positive page_number is still a malformed (rejected) citation.
    const result = await harness?.db.query(
      `insert into evidence (artifact_version_id, criterion_id, evidence_type, document_id, page_number, quote_text, created_by_principal_id)
       values ($1, 'incident_notice', 'document_quote', $2, 4, 'A quote that was never on page four.', $3)`,
      [SUBMITTED_VERSION_ID, DOCUMENT_ID, TEST_OWNER_ID],
    );
    expect(result?.rowCount).toBe(1);

    await expectFailure(
      `insert into evidence (artifact_version_id, criterion_id, evidence_type, document_id, page_number, quote_text, created_by_principal_id)
       values ($1, 'security_assurance', 'document_quote', $2, 2, 'Document does not exist.', $3)`,
      [SUBMITTED_VERSION_ID, "00000000-0000-4000-8000-0000000000f1", TEST_OWNER_ID],
      // evidence_scope_guard (migration 001) fires BEFORE the document FK and rejects
      // the unknown document itself; the FK remains the second line behind it.
      "EVIDENCE_SCOPE: document not found",
    );
    await expectFailure(
      `insert into evidence (artifact_version_id, criterion_id, evidence_type, document_id, page_number, quote_text, created_by_principal_id)
       values ($1, 'security_assurance', 'document_quote', $2, 0, 'Pages are one-based.', $3)`,
      [SUBMITTED_VERSION_ID, DOCUMENT_ID, TEST_OWNER_ID],
      "violates check constraint",
    );
  });
});

describe("migration 001 immutability triggers (submitted versions / event ledger)", () => {
  it("blocks content/provenance edits of a submitted version (IMMUTABLE_ARTIFACT_VERSION)", async () => {
    await expectFailure(
      `update artifact_versions set content_sha256 = $3 where id = $1 and status = $2`,
      [OTHER_SUBMITTED_VERSION_ID, "submitted", "e".repeat(64)],
      "IMMUTABLE_ARTIFACT_VERSION",
    );
    await expectFailure(
      `update artifact_versions set storage_key = 'mock-memory:rewritten' where id = $1`,
      [OTHER_SUBMITTED_VERSION_ID],
      "IMMUTABLE_ARTIFACT_VERSION",
    );
  });

  it("blocks a submitted version from returning to draft (INVALID_ARTIFACT_TRANSITION)", async () => {
    await expectFailure(
      `update artifact_versions set status = 'draft' where id = $1`,
      [OTHER_SUBMITTED_VERSION_ID],
      "INVALID_ARTIFACT_TRANSITION",
    );
  });

  it("blocks deletion of a submitted version (IMMUTABLE_ARTIFACT_VERSION)", async () => {
    await expectFailure(
      `delete from artifact_versions where id = $1`,
      [OTHER_SUBMITTED_VERSION_ID],
      "IMMUTABLE_ARTIFACT_VERSION",
    );
  });

  it("still allows workflow status advance and draft-version edits", async () => {
    // The trigger is scoped to content/provenance AFTER submission: the acceptance flow
    // relies on the status column being able to advance (submitted → accepted).
    const advanced = await harness?.db.query(
      `update artifact_versions set status = 'under_review' where id = $1`,
      [OTHER_SUBMITTED_VERSION_ID],
    );
    expect(advanced?.rowCount).toBe(1);
    // A DRAFT version is still editable (submission is what freezes the content).
    const draftEdit = await harness?.db.query(
      `update artifact_versions set content_sha256 = $2 where id = $1 and status = 'draft'`,
      [DRAFT_VERSION_ID, "f".repeat(64)],
    );
    expect(draftEdit?.rowCount).toBe(1);
  });

  it("keeps the domain event ledger append-only (IMMUTABLE_RECORD)", async () => {
    await expectFailure(
      `update domain_events set event_type = 'goal.tampered' where goal_id = $1`,
      [GOAL_ID],
      "IMMUTABLE_RECORD",
    );
    await expectFailure(
      `delete from domain_events where goal_id = $1`,
      [GOAL_ID],
      "IMMUTABLE_RECORD",
    );
  });
});

describe("migration 001 submission and execution guards", () => {
  it("rejects a non-draft version without submitted_at (check constraint)", async () => {
    // The artifact.submit path this phase relies on: any status past draft must carry the
    // submission timestamp.
    await expectFailure(
      `insert into artifact_versions (id, artifact_id, version_number, content_type, storage_key, content_sha256,
         created_by_principal_id, execution_id, status)
       values ($1, $2, 4, 'application/json', 'mock-memory:v4', $3, $4, null, 'submitted')`,
      ["00000000-0000-4000-8000-00000000020d", ARTIFACT_ID, "1".repeat(64), TEST_OWNER_ID],
      "violates check constraint",
    );
  });

  it("rejects a duplicate (artifact_id, version_number) (unique constraint)", async () => {
    await expectFailure(
      `insert into artifact_versions (id, artifact_id, version_number, content_type, storage_key, content_sha256,
         created_by_principal_id, execution_id, status)
       values ($1, $2, 1, 'application/json', 'mock-memory:v1-clone', $3, $4, null, 'draft')`,
      ["00000000-0000-4000-8000-00000000020e", ARTIFACT_ID, "2".repeat(64), TEST_OWNER_ID],
      "violates unique constraint",
    );
  });

  it("rejects a failed execution without finished_at (check constraint)", async () => {
    // The Fireworks-500 route path persists status='failed' WITH an error class; the DB
    // requires the terminal timestamp to be present on any finished status.
    await expectFailure(
      `insert into executions (organization_id, goal_id, source_space_id, task_id, principal_id, mandate_id,
         provider, model, status, trace_id, error_code, error_message_safe, started_at)
       values ($1, $2, $3, $4, $5, $6, 'fireworks', 'deepseek-v4p1-flash-1214-ultrafast', 'failed', $7,
         'FIREWORKS_HTTP_RETRYABLE', 'HTTP 500 after 3 attempts', now())`,
      [TEST_ORG_ID, GOAL_ID, SPACE_ID, TASK_ID, TEST_AGENT_ID, MANDATE_ID, TRACE_ID],
      "violates check constraint",
    );
  });

  it("accepts a failed execution recorded with finished_at and the error class", async () => {
    const result = await harness?.db.query(
      `insert into executions (organization_id, goal_id, source_space_id, task_id, principal_id, mandate_id,
         provider, model, status, trace_id, error_code, error_message_safe, started_at, finished_at, duration_ms)
       values ($1, $2, $3, $4, $5, $6, 'fireworks', 'deepseek-v4p1-flash-1214-ultrafast', 'failed', $7,
         'FIREWORKS_HTTP_RETRYABLE', 'HTTP 500 after 3 attempts', now() - interval '3 seconds', now(), 3000)`,
      [TEST_ORG_ID, GOAL_ID, SPACE_ID, TASK_ID, TEST_AGENT_ID, MANDATE_ID, TRACE_ID],
    );
    expect(result?.rowCount).toBe(1);
  });
});
