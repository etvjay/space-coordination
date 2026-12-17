import { describe, expect, it } from "vitest";
import {
  createFireworksClient,
  createFireworksClientFromEnv,
  FireworksError,
  FireworksTransportError,
  jsonSchemaResponseFormat,
  loadFireworksConfigFromEnv,
} from "../lib/fireworks/client.ts";
import {
  completionEnvelope,
  createFakeClock,
  createMockTransport,
  jsonHttpResponse,
} from "./helpers/mock-transport.ts";

const API_KEY = "fw-test-secret-key-do-not-log";
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
};

describe("Fireworks client", () => {
  it("reads defaults from env: base URL, model auto, key from FIREWORKS_API_KEY", () => {
    const config = loadFireworksConfigFromEnv({});
    expect(config.baseUrl).toBe("https://api.fireworks.ai/inference/v1");
    expect(config.model).toBe("auto");
    expect(config.apiKey).toBe("");

    const custom = loadFireworksConfigFromEnv({
      FIREWORKS_API_KEY: API_KEY,
      FIREWORKS_BASE_URL: "https://example.invalid/v1/",
      FIREWORKS_MODEL: "accounts/fireworks/routers/auto",
    });
    expect(custom.apiKey).toBe(API_KEY);
    expect(custom.baseUrl).toBe("https://example.invalid/v1");
    expect(custom.model).toBe("accounts/fireworks/routers/auto");
  });

  it("sends strict json_schema and captures request id, served model, cost, latency and finish reason", async () => {
    const clock = createFakeClock(1000);
    const mock = createMockTransport(() => {
      clock.advance(42);
      return jsonHttpResponse(completionEnvelope(JSON.stringify({ ok: true })));
    });
    const client = createFireworksClientFromEnv(
      { FIREWORKS_API_KEY: API_KEY },
      {
        transport: mock.transport,
        now: clock.now,
        sleep: clock.sleep,
        random: () => 1,
      },
    );

    const result = await client.chat.completions.create({
      messages: [{ role: "user", content: "Return ok=true" }],
      temperature: 0.1,
      max_tokens: 200,
      response_format: jsonSchemaResponseFormat("smoke_schema_v1", SCHEMA),
    });

    expect(mock.calls).toHaveLength(1);
    const call = mock.calls[0]!;
    expect(call.url).toBe("https://api.fireworks.ai/inference/v1/chat/completions");
    expect(call.method).toBe("POST");
    expect(call.headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(call.headers["Content-Type"]).toBe("application/json");
    expect(call.headers["Idempotency-Key"]).toBeTruthy();
    expect(call.body.model).toBe("auto");
    expect(call.body.temperature).toBe(0.1);
    expect(call.body.max_tokens).toBe(200);
    expect(call.body.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "smoke_schema_v1", schema: SCHEMA, strict: true },
    });

    expect(result.providerRequestId).toBe("chatcmpl-test-0001");
    expect(result.servedModel).toBe("deepseek-v4p1-flash-1214-ultrafast");
    expect(result.servedModelSource).toBe("header");
    expect(result.requestedModel).toBe("auto");
    expect(result.usage.costUsd).toBe(0.00004);
    expect(result.usage.promptTokens).toBe(1200);
    expect(result.usage.completionTokens).toBe(420);
    expect(result.usage.totalTokens).toBe(1620);
    expect(result.latencyMs).toBe(42);
    expect(result.finishReason).toBe("stop");
    expect(result.attempts).toBe(1);
    expect(result.content).toBe(JSON.stringify({ ok: true }));
    expect(result.idempotencyKey).toBe(call.headers["Idempotency-Key"]);
  });

  it("falls back to response body model when the router header is absent", async () => {
    const mock = createMockTransport(() =>
      jsonHttpResponse(completionEnvelope(JSON.stringify({ ok: true })), {
        headers: { "x-firerouter-served-model": "" },
      }),
    );
    const client = createFireworksClient({
      apiKey: API_KEY,
      transport: mock.transport,
    });
    const result = await client.chat.completions.create({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.servedModel).toBe("deepseek-v4p1-flash-1214-ultrafast");
    expect(result.servedModelSource).toBe("body");
  });

  it("retries transient 5xx within the budget and reuses the same Idempotency-Key", async () => {
    const clock = createFakeClock(0);
    const mock = createMockTransport((call) => {
      clock.advance(100);
      if (call.index === 0) {
        return jsonHttpResponse({ error: "overloaded" }, { status: 503 });
      }
      return jsonHttpResponse(completionEnvelope(JSON.stringify({ ok: true })));
    });
    const client = createFireworksClient({
      apiKey: API_KEY,
      transport: mock.transport,
      now: clock.now,
      sleep: clock.sleep,
      random: () => 1,
      baseBackoffMs: 500,
      maxAttempts: 3,
      totalBudgetMs: 60_000,
    });

    const result = await client.chat.completions.create({
      messages: [{ role: "user", content: "hi" }],
      idempotencyKey: "idem-key-fixed-0001",
    });

    expect(mock.calls).toHaveLength(2);
    expect(mock.calls[0]!.headers["Idempotency-Key"]).toBe("idem-key-fixed-0001");
    expect(mock.calls[1]!.headers["Idempotency-Key"]).toBe("idem-key-fixed-0001");
    expect(mock.calls[0]!.bodyText).toBe(mock.calls[1]!.bodyText);
    expect(clock.sleeps).toEqual([500]);
    expect(result.attempts).toBe(2);
    expect(result.idempotencyKey).toBe("idem-key-fixed-0001");
    expect(result.latencyMs).toBe(700);
  });

  it("retries HTTP 429 and network/timeout transport failures", async () => {
    const clock = createFakeClock(0);
    let callCount = 0;
    const mock = createMockTransport(() => {
      callCount += 1;
      clock.advance(10);
      if (callCount === 1) return jsonHttpResponse({ error: "rate" }, { status: 429 });
      if (callCount === 2) {
        throw new FireworksTransportError("timeout", "timed out");
      }
      return jsonHttpResponse(completionEnvelope(JSON.stringify({ ok: true })));
    });
    const client = createFireworksClient({
      apiKey: API_KEY,
      transport: mock.transport,
      now: clock.now,
      sleep: clock.sleep,
      random: () => 0.5,
      baseBackoffMs: 100,
      maxAttempts: 4,
    });
    const result = await client.chat.completions.create({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(mock.calls).toHaveLength(3);
    expect(result.attempts).toBe(3);
  });

  it("does not retry a non-retryable 4xx", async () => {
    const clock = createFakeClock(0);
    const mock = createMockTransport(() => {
      clock.advance(5);
      return jsonHttpResponse({ error: "bad request" }, { status: 400 });
    });
    const client = createFireworksClient({
      apiKey: API_KEY,
      transport: mock.transport,
      now: clock.now,
      sleep: clock.sleep,
      maxAttempts: 5,
    });
    let caught: unknown;
    try {
      await client.chat.completions.create({
        messages: [{ role: "user", content: "hi" }],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FireworksError);
    const error = caught as FireworksError;
    expect(error.code).toBe("FIREWORKS_HTTP_ERROR");
    expect(error.status).toBe(400);
    expect(error.retryable).toBe(false);
    expect(error.attempts).toBe(1);
    expect(mock.calls).toHaveLength(1);
    expect(clock.sleeps).toHaveLength(0);
    expect(error.message).not.toContain(API_KEY);
  });

  it("stops retrying when the 60s total budget would be exceeded", async () => {
    const clock = createFakeClock(0);
    const mock = createMockTransport(() => {
      clock.advance(30_000);
      return jsonHttpResponse({ error: "unavailable" }, { status: 503 });
    });
    const client = createFireworksClient({
      apiKey: API_KEY,
      transport: mock.transport,
      now: clock.now,
      sleep: clock.sleep,
      random: () => 1,
      baseBackoffMs: 1_000,
      maxAttempts: 5,
      totalBudgetMs: 60_000,
    });
    await expect(
      client.chat.completions.create({
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toMatchObject({
      code: "FIREWORKS_HTTP_RETRYABLE",
      status: 503,
      attempts: 2,
    });
    expect(mock.calls).toHaveLength(2);
  });

  it("refuses to call the transport when FIREWORKS_API_KEY is missing", async () => {
    const mock = createMockTransport(() =>
      jsonHttpResponse(completionEnvelope(JSON.stringify({ ok: true }))),
    );
    const client = createFireworksClientFromEnv(
      { FIREWORKS_API_KEY: "" },
      { transport: mock.transport },
    );
    await expect(
      client.chat.completions.create({
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toMatchObject({
      code: "FIREWORKS_MISSING_API_KEY",
      retryable: false,
      attempts: 0,
    });
    expect(mock.calls).toHaveLength(0);
  });

  it("rejects non-JSON provider bodies and never echoes the API key", async () => {
    const mock = createMockTransport(() =>
      jsonHttpResponse("<html>gateway error</html>", { status: 200 }),
    );
    const client = createFireworksClient({
      apiKey: API_KEY,
      transport: mock.transport,
    });
    let caught: unknown;
    try {
      await client.chat.completions.create({
        messages: [{ role: "user", content: "hi" }],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FireworksError);
    expect((caught as FireworksError).code).toBe("FIREWORKS_INVALID_RESPONSE");
    expect((caught as Error).message).not.toContain(API_KEY);
  });

  it("exhausts attempts on repeated timeouts and reports FIREWORKS_TIMEOUT", async () => {
    const clock = createFakeClock(0);
    const mock = createMockTransport(() => {
      clock.advance(10);
      throw new FireworksTransportError("timeout", "Fireworks request timed out");
    });
    const client = createFireworksClient({
      apiKey: API_KEY,
      transport: mock.transport,
      now: clock.now,
      sleep: clock.sleep,
      random: () => 1,
      baseBackoffMs: 10,
      maxAttempts: 2,
    });
    await expect(
      client.chat.completions.create({
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toMatchObject({
      code: "FIREWORKS_TIMEOUT",
      attempts: 2,
    });
    expect(mock.calls).toHaveLength(2);
  });
});
