/**
 * Runtime request/response schemas for the SpaceCoord API (docs/implementation/openapi.yaml,
 * docs/implementation/03-api-and-command-contract.md).
 *
 * Where the OpenAPI document is looser than the database migration
 * (supabase/migrations/001_initial_schema.sql), the stricter rule is implemented here and the
 * delta is listed in the migration header + the BEDROCK handoff report. Request objects are
 * `.strict()`: unknown fields are rejected with 422 instead of being silently ignored, so a
 * client cannot smuggle `issued_by_principal_id` or `reviewer_principal_id` into a command.
 */

import { z } from "zod";

export const IDEMPOTENCY_KEY_MIN_LENGTH = 8;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const EVENTS_DEFAULT_LIMIT = 100;
export const EVENTS_MAX_LIMIT = 500;

export const uuidSchema = z.string().uuid("must be a UUID");

export const idempotencyKeySchema = z
  .string()
  .min(IDEMPOTENCY_KEY_MIN_LENGTH, `must be at least ${IDEMPOTENCY_KEY_MIN_LENGTH} characters`)
  .max(IDEMPOTENCY_KEY_MAX_LENGTH, `must be at most ${IDEMPOTENCY_KEY_MAX_LENGTH} characters`)
  .regex(/^[\x21-\x7e]+$/, "must contain visible ASCII characters only");

export const goalStatusSchema = z.enum([
  "draft",
  "active",
  "paused",
  "completed",
  "archived",
]);

export const coordinationRequestTypeSchema = z.enum([
  "clarification",
  "input_required",
  "artifact_request",
  "review_request",
  "handoff",
  "dependency_resolution",
  "escalation",
]);

export const acceptanceDecisionSchema = z.enum([
  "accepted",
  "revision_requested",
  "rejected",
]);

export const criterionSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(300),
    mandatory: z.boolean(),
  })
  .strict();

/**
 * Task rubric entry: the goal-criterion shape plus the optional `description` that
 * TaskCriterion (lib/store/types.ts) and tasks.acceptance_criteria (jsonb) already carry.
 * The live store persists and returns it, so the request schema must accept it too —
 * otherwise the API could never round-trip a rubric note it displays.
 */
export const taskCriterionSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().min(1).max(1000).optional(),
    mandatory: z.boolean(),
  })
  .strict();

/** POST /api/v1/goals (openapi GoalCreate). */
export const goalCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    objective: z.string().trim().min(1).max(10000),
    constraints: z.array(z.string().trim().min(1).max(1000)).max(50).optional(),
    definition_of_done: z.array(criterionSchema).min(1).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.definition_of_done.forEach((criterion, index) => {
      if (seen.has(criterion.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["definition_of_done", index, "id"],
          message: `duplicate criterion id "${criterion.id}"`,
        });
      }
      seen.add(criterion.id);
    });
  });

/** POST /api/v1/goals/{goalId}/source-spaces (openapi SourceSpaceCreate). */
export const sourceSpaceCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    purpose: z.string().trim().min(1).max(4000),
    responsibility_statement: z.string().trim().min(1).max(4000),
    parent_space_id: uuidSchema.nullable().optional(),
    context_policy: z.record(z.unknown()).optional(),
  })
  .strict();

/** POST /api/v1/goals/{goalId}/agents — create an agent principal in the caller's organization. */
export const agentCreateSchema = z
  .object({
    display_name: z.string().trim().min(1).max(120),
  })
  .strict();

/** POST /api/v1/coordination-requests (openapi CoordinationRequestCreate). */
export const coordinationRequestCreateSchema = z
  .object({
    goal_id: uuidSchema,
    requester_space_id: uuidSchema,
    target_space_id: uuidSchema,
    type: coordinationRequestTypeSchema,
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(4000),
    required_output: z.record(z.unknown()),
    linked_objects: z.record(z.unknown()).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    // A coordination request is a cross-space request: requester and target must differ.
    if (value.requester_space_id === value.target_space_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["target_space_id"],
        message: "target_space_id must differ from requester_space_id",
      });
    }
  });

/** GET /api/v1/goals/{goalId}/events?after=&limit= */
export const eventsQuerySchema = z
  .object({
    after: z.string().regex(/^\d+$/, "must be a non-negative integer").optional(),
    limit: z.string().regex(/^\d+$/, "must be a positive integer").optional(),
  })
  .strict()
  .transform((query, ctx) => {
    const after = query.after === undefined ? 0 : Number(query.after);
    const limit = query.limit === undefined ? EVENTS_DEFAULT_LIMIT : Number(query.limit);
    if (!Number.isSafeInteger(after) || after < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["after"],
        message: "after must be an integer >= 0",
      });
      return z.NEVER;
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > EVENTS_MAX_LIMIT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["limit"],
        message: `limit must be an integer between 1 and ${EVENTS_MAX_LIMIT}`,
      });
      return z.NEVER;
    }
    return { after, limit };
  });

// ---------------------------------------------------------------------------
// Response schemas (used by tests and by the typed route handlers)
// ---------------------------------------------------------------------------

export const goalSchema = z
  .object({
    id: uuidSchema,
    title: z.string(),
    objective: z.string(),
    status: goalStatusSchema,
    created_at: z.string().datetime({ offset: true }),
  })
  .passthrough();

export const commandEventSchema = z
  .object({
    event_id: uuidSchema,
    event_seq: z.number().int(),
  })
  .passthrough();

export const commandResponseSchema = z
  .object({
    data: z.record(z.unknown()),
    event: commandEventSchema.optional(),
    request_id: uuidSchema,
  })
  .passthrough();

export const errorResponseSchema = z
  .object({
    error: z
      .object({
        code: z.string(),
        message: z.string(),
        details: z.record(z.unknown()).optional(),
      })
      .strict(),
    request_id: uuidSchema,
  })
  .strict();

export const eventPageSchema = z
  .object({
    events: z.array(z.record(z.unknown())),
    next_cursor: z.number().int().nullable(),
  })
  .passthrough();

export const spaceViewSchema = z
  .object({
    goal_id: uuidSchema,
    generated_at: z.string().datetime({ offset: true }),
  })
  .passthrough();

export type GoalCreateInput = z.infer<typeof goalCreateSchema>;
export type CriterionInput = z.infer<typeof criterionSchema>;
export type SourceSpaceCreateInput = z.infer<typeof sourceSpaceCreateSchema>;
export type AgentCreateInput = z.infer<typeof agentCreateSchema>;
export type CoordinationRequestCreateInput = z.infer<typeof coordinationRequestCreateSchema>;
export type EventsQuery = z.infer<typeof eventsQuerySchema>;
export type GoalStatus = z.infer<typeof goalStatusSchema>;
export type CoordinationRequestType = z.infer<typeof coordinationRequestTypeSchema>;
export type AcceptanceDecision = z.infer<typeof acceptanceDecisionSchema>;
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
export type CommandResponse = z.infer<typeof commandResponseSchema>;

// ---------------------------------------------------------------------------
// Phase 3/4 P0 completion: tasks, dependencies, mandates, coordination
// lifecycle commands, artifact submit (docs/implementation/03 §3, 07 §6-§7).
// ---------------------------------------------------------------------------

/** POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks (doc 03: task.create). */
export const taskCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(10000).optional(),
    assignee_principal_id: uuidSchema.nullable().optional(),
    mandate_id: uuidSchema.optional(),
    acceptance_criteria: z.array(taskCriterionSchema).max(100).optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
    due_at: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

/**
 * POST /api/v1/goals/{goalId}/dependencies (doc 03 §3; doc 05 §8: a required dependency in
 * pending/failed state blocks the dependent task).
 */
export const dependencyCreateSchema = z
  .object({
    dependent_task_id: uuidSchema,
    prerequisite_type: z.enum([
      "task",
      "artifact_version",
      "coordination_request",
      "acceptance_decision",
    ]),
    prerequisite_id: uuidSchema,
    dependency_kind: z.enum(["required", "informational"]).optional(),
  })
  .strict();

/** POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/mandates (doc 03: mandate.issue). */
export const mandateCreateSchema = z
  .object({
    subject_principal_id: uuidSchema,
    scope_json: z.record(z.unknown()).optional(),
    allowed_operations: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    denied_operations: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    allowed_models: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    expires_at: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

/**
 * POST /api/v1/coordination-requests/{requestId}/acknowledge — no client domain fields
 * (doc 03 §4: named commands, not PATCH status).
 */
export const coordinationAcknowledgeSchema = z.object({}).strict();

/** POST /api/v1/coordination-requests/{requestId}/respond */
export const coordinationRespondSchema = z
  .object({
    response_text: z.string().trim().min(1).max(10000).optional(),
    artifact_version_id: uuidSchema.optional(),
    resolve: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => value.response_text !== undefined || value.artifact_version_id !== undefined,
    { message: "response_text or artifact_version_id is required" },
  );

/** POST /api/v1/coordination-requests/{requestId}/decline */
export const coordinationDeclineSchema = z
  .object({
    reason: z.string().trim().min(1).max(4000),
  })
  .strict();

/** POST /api/v1/artifact-versions/{versionId}/submit — no client domain fields (doc 03 §4). */
export const artifactSubmitSchema = z.object({}).strict();

export type TaskCreateInput = z.infer<typeof taskCreateSchema>;
export type TaskCriterionInput = z.infer<typeof taskCriterionSchema>;
export type DependencyCreateInput = z.infer<typeof dependencyCreateSchema>;
export type MandateCreateInput = z.infer<typeof mandateCreateSchema>;
export type CoordinationRespondInput = z.infer<typeof coordinationRespondSchema>;
export type CoordinationDeclineInput = z.infer<typeof coordinationDeclineSchema>;

// ---------------------------------------------------------------------------
// Task transition + decision dossier (gap-closing, 2026-12-18)
// ---------------------------------------------------------------------------

/**
 * POST /api/v1/tasks/{taskId}/transition — the task state machine of doc 02 §6:
 * draft → ready → in_progress → submitted → completed, plus ready/in_progress → blocked,
 * blocked → ready and in_progress → canceled. Guard failures (illegal edge, still-blocked
 * task, task without an accepted artifact) are domain errors (409), not schema errors.
 */
export const taskTransitionSchema = z
  .object({
    status: z.enum(["ready", "in_progress", "blocked", "submitted", "completed", "canceled"]),
    note: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

/**
 * POST /api/v1/goals/{goalId}/dossier — assemble the decision dossier export from
 * accepted artifact versions only (doc 10 §3F). Empty body is valid: the dossier space is
 * resolved by name ("Decision Dossier"), or pass source_space_id explicitly.
 */
export const dossierAssembleSchema = z
  .object({
    source_space_id: uuidSchema.optional(),
  })
  .strict();

export type TaskTransitionInput = z.infer<typeof taskTransitionSchema>;
export type DossierAssembleInput = z.infer<typeof dossierAssembleSchema>;

// ---------------------------------------------------------------------------
// Membership management (per-Space authorization surface, 2026-12-20)
// ---------------------------------------------------------------------------

const MEMBER_EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

export const membershipRoleSchema = z.enum([
  "owner",
  "space_lead",
  "contributor",
  "reviewer",
  "observer",
]);

/** POST /api/v1/goals/{goalId}/memberships */
export const membershipGrantSchema = z
  .object({
    email: z
      .string()
      .trim()
      .min(3)
      .max(254)
      .regex(MEMBER_EMAIL_PATTERN, "must be a valid email address"),
    role: membershipRoleSchema,
    source_space_id: z.string().uuid().nullable().optional(),
  })
  .strict();

/** POST /api/v1/memberships/{membershipId}/revoke — empty body. */
export const membershipRevokeSchema = z.object({}).strict();

export type MembershipGrantRequest = z.infer<typeof membershipGrantSchema>;
