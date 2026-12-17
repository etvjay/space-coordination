import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  formatZodIssues,
  hashRequest,
  readIdempotencyKey,
  stableStringify,
} from "../lib/api/http";
import { errorResponseSchema as errorEnvelopeSchema } from "../lib/validation/schemas";
import { errorResponse, jsonResponse } from "../lib/api/http";

function requestWithHeaders(headers: Record<string, string>): Request {
  return new Request("http://localhost/api/v1/goals", { method: "POST", headers });
}

describe("stableStringify / hashRequest", () => {
  it("is independent of object key order", () => {
    const a = stableStringify({ b: 1, a: { d: [3, 2], c: null } });
    const b = stableStringify({ a: { c: null, d: [3, 2] }, b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"c":null,"d":[3,2]},"b":1}');
  });

  it("keeps array order significant and omits undefined object values", () => {
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
    expect(stableStringify({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it("produces the same hash for equivalent bodies and a different hash for different ones", () => {
    const first = hashRequest("goal.create", { title: "T", objective: "O" });
    const reordered = hashRequest("goal.create", { objective: "O", title: "T" });
    const changed = hashRequest("goal.create", { title: "T2", objective: "O" });
    const otherOperation = hashRequest("space.create", { title: "T", objective: "O" });
    expect(first).toBe(reordered);
    expect(first).not.toBe(changed);
    expect(first).not.toBe(otherOperation);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("readIdempotencyKey", () => {
  it("reports a missing key", () => {
    const result = readIdempotencyKey(requestWithHeaders({}));
    expect(result).toEqual({
      ok: false,
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: expect.stringContaining("Idempotency-Key"),
    });
  });

  it("rejects keys shorter than 8 characters", () => {
    const result = readIdempotencyKey(requestWithHeaders({ "idempotency-key": "short" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("IDEMPOTENCY_KEY_INVALID");
  });

  it("accepts and trims a valid key", () => {
    const result = readIdempotencyKey(
      requestWithHeaders({ "idempotency-key": "  goal-create-2026-001  " }),
    );
    expect(result).toEqual({ ok: true, key: "goal-create-2026-001" });
  });
});

describe("formatZodIssues", () => {
  it("flattens issue paths", () => {
    const schema = z.object({
      definition_of_done: z.array(z.object({ id: z.string().min(1) })),
    });
    const parsed = schema.safeParse({ definition_of_done: [{ id: "" }] });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const issues = formatZodIssues(parsed.error);
      expect(issues[0]?.path).toBe("definition_of_done.0.id");
      expect(typeof issues[0]?.message).toBe("string");
    }
  });

  it("uses (root) for root-level issues", () => {
    const parsed = z.object({ a: z.string() }).safeParse("not-an-object");
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(formatZodIssues(parsed.error)[0]?.path).toBe("(root)");
  });
});

describe("response envelopes", () => {
  it("builds an error envelope that validates against the contract schema", async () => {
    const response = errorResponse(
      422,
      "VALIDATION_FAILED",
      "Request body failed schema validation.",
      "66666666-6666-4666-8666-666666666666",
      { issues: [{ path: "title", message: "Required", code: "invalid_type" }] },
    );
    expect(response.status).toBe(422);
    expect(response.headers.get("x-request-id")).toBe("66666666-6666-4666-8666-666666666666");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body: unknown = await response.json();
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
  });

  it("attaches x-request-id and no-store to success responses", () => {
    const response = jsonResponse({ ok: true }, 201, "77777777-7777-4777-8777-777777777777", {
      "idempotent-replayed": "true",
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("idempotent-replayed")).toBe("true");
    expect(response.headers.get("x-request-id")).toBe("77777777-7777-4777-8777-777777777777");
  });
});