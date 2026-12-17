import { describe, expect, it } from "vitest";
import {
  commandResponseSchema,
  coordinationRequestCreateSchema,
  errorResponseSchema,
  eventsQuerySchema,
  goalCreateSchema,
  idempotencyKeySchema,
  sourceSpaceCreateSchema,
} from "../lib/validation/schemas";

const GOAL_ID = "11111111-1111-4111-8111-111111111111";
const SPACE_A = "22222222-2222-4222-8222-222222222222";
const SPACE_B = "33333333-3333-4333-8333-333333333333";

const validGoal = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment for the stated business use.",
  constraints: ["Use only the supplied fictional vendor packet."],
  definition_of_done: [
    { id: "retention_deletion", title: "Retention and deletion", mandatory: true },
    { id: "security_assurance", title: "Independent security assurance", mandatory: false },
  ],
};

describe("idempotencyKeySchema", () => {
  it("accepts 8-128 visible ASCII characters", () => {
    expect(idempotencyKeySchema.safeParse("goal-create-001").success).toBe(true);
    expect(idempotencyKeySchema.safeParse("a".repeat(128)).success).toBe(true);
  });

  it("rejects short, long and whitespace-bearing keys", () => {
    expect(idempotencyKeySchema.safeParse("short").success).toBe(false);
    expect(idempotencyKeySchema.safeParse("a".repeat(129)).success).toBe(false);
    expect(idempotencyKeySchema.safeParse("has space key").success).toBe(false);
  });
});

describe("goalCreateSchema", () => {
  it("accepts a valid goal and trims strings", () => {
    const parsed = goalCreateSchema.safeParse({
      ...validGoal,
      title: "  Evaluate Northstar Data Systems  ",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.title).toBe("Evaluate Northstar Data Systems");
      expect(parsed.data.constraints).toEqual(["Use only the supplied fictional vendor packet."]);
    }
  });

  it("defaults constraints to undefined when omitted (handler applies [])", () => {
    const { constraints: _omitted, ...withoutConstraints } = validGoal;
    const parsed = goalCreateSchema.safeParse(withoutConstraints);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.constraints).toBeUndefined();
  });

  it("requires title, objective and at least one criterion", () => {
    expect(goalCreateSchema.safeParse({ ...validGoal, title: "   " }).success).toBe(false);
    expect(goalCreateSchema.safeParse({ ...validGoal, title: "x".repeat(201) }).success).toBe(false);
    expect(goalCreateSchema.safeParse({ ...validGoal, objective: "x".repeat(10001) }).success).toBe(false);
    expect(goalCreateSchema.safeParse({ ...validGoal, definition_of_done: [] }).success).toBe(false);
    const { objective: _missing, ...noObjective } = validGoal;
    expect(goalCreateSchema.safeParse(noObjective).success).toBe(false);
  });

  it("requires mandatory to be an explicit boolean on each criterion", () => {
    const parsed = goalCreateSchema.safeParse({
      ...validGoal,
      definition_of_done: [{ id: "a", title: "A" }],
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects duplicate criterion ids", () => {
    const parsed = goalCreateSchema.safeParse({
      ...validGoal,
      definition_of_done: [
        { id: "dup", title: "One", mandatory: true },
        { id: "dup", title: "Two", mandatory: true },
      ],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.message.includes("duplicate criterion id"))).toBe(true);
    }
  });

  it("rejects unknown fields so client-supplied authority fields cannot be smuggled", () => {
    const parsed = goalCreateSchema.safeParse({
      ...validGoal,
      owner_principal_id: "44444444-4444-4444-8444-444444444444",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("sourceSpaceCreateSchema", () => {
  const validSpace = {
    name: "Security and Privacy Review",
    purpose: "Review the vendor packet for security, privacy and operational risks.",
    responsibility_statement: "Identify supported, missing and conflicting evidence.",
  };

  it("accepts a valid Source Space with nullable parent", () => {
    const parsed = sourceSpaceCreateSchema.safeParse({
      ...validSpace,
      parent_space_id: null,
      context_policy: { read_goal_context: true, read_other_drafts: false },
    });
    expect(parsed.success).toBe(true);
  });

  it("enforces the database length limits", () => {
    expect(sourceSpaceCreateSchema.safeParse({ ...validSpace, name: "x".repeat(161) }).success).toBe(false);
    expect(sourceSpaceCreateSchema.safeParse({ ...validSpace, name: "  " }).success).toBe(false);
    expect(sourceSpaceCreateSchema.safeParse({ ...validSpace, purpose: "x".repeat(4001) }).success).toBe(false);
    expect(
      sourceSpaceCreateSchema.safeParse({ ...validSpace, responsibility_statement: "x".repeat(4001) })
        .success,
    ).toBe(false);
  });

  it("rejects a non-UUID parent and unknown fields", () => {
    expect(sourceSpaceCreateSchema.safeParse({ ...validSpace, parent_space_id: "parent" }).success).toBe(false);
    expect(sourceSpaceCreateSchema.safeParse({ ...validSpace, issued_by_principal_id: GOAL_ID }).success).toBe(
      false,
    );
  });
});

describe("coordinationRequestCreateSchema", () => {
  const validRequest = {
    goal_id: GOAL_ID,
    requester_space_id: SPACE_A,
    target_space_id: SPACE_B,
    type: "input_required",
    title: "Provide the vendor's retention and deletion terms",
    description: "The current packet does not identify a retention period.",
    required_output: { kind: "source_document_or_explicit_gap" },
  };

  it("accepts a valid cross-space request", () => {
    const parsed = coordinationRequestCreateSchema.safeParse({
      ...validRequest,
      linked_objects: { criterion_ids: ["retention_deletion"] },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a request whose requester and target space are identical", () => {
    const parsed = coordinationRequestCreateSchema.safeParse({
      ...validRequest,
      target_space_id: SPACE_A,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.path.includes("target_space_id"))).toBe(true);
    }
  });

  it("rejects an unknown request type and a missing required_output", () => {
    expect(
      coordinationRequestCreateSchema.safeParse({ ...validRequest, type: "small_talk" }).success,
    ).toBe(false);
    const { required_output: _omitted, ...withoutOutput } = validRequest;
    expect(coordinationRequestCreateSchema.safeParse(withoutOutput).success).toBe(false);
  });

  it("rejects an empty description and unknown fields", () => {
    expect(coordinationRequestCreateSchema.safeParse({ ...validRequest, description: "  " }).success).toBe(false);
    expect(
      coordinationRequestCreateSchema.safeParse({ ...validRequest, requester_principal_id: GOAL_ID })
        .success,
    ).toBe(false);
  });
});

describe("eventsQuerySchema", () => {
  it("applies defaults", () => {
    const parsed = eventsQuerySchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ after: 0, limit: 100 });
  });

  it("parses numeric strings", () => {
    const parsed = eventsQuerySchema.safeParse({ after: "12", limit: "500" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual({ after: 12, limit: 500 });
  });

  it("rejects out-of-range and non-integer values", () => {
    expect(eventsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(eventsQuerySchema.safeParse({ limit: "501" }).success).toBe(false);
    expect(eventsQuerySchema.safeParse({ after: "-1" }).success).toBe(false);
    expect(eventsQuerySchema.safeParse({ after: "1.5" }).success).toBe(false);
    expect(eventsQuerySchema.safeParse({ after: "abc" }).success).toBe(false);
  });

  it("rejects unknown query parameters", () => {
    expect(eventsQuerySchema.safeParse({ cursor: "1" }).success).toBe(false);
  });
});

describe("response schemas", () => {
  it("validates the standard command envelope", () => {
    const parsed = commandResponseSchema.safeParse({
      data: { id: GOAL_ID, status: "draft" },
      event: { event_id: "55555555-5555-4555-8555-555555555555", event_seq: 1 },
      request_id: "66666666-6666-4666-8666-666666666666",
    });
    expect(parsed.success).toBe(true);
  });

  it("validates the standard error envelope and rejects a missing request_id", () => {
    const envelope = {
      error: { code: "VALIDATION_FAILED", message: "Request body failed schema validation." },
      request_id: "66666666-6666-4666-8666-666666666666",
    };
    expect(errorResponseSchema.safeParse(envelope).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: envelope.error }).success).toBe(false);
  });
});
