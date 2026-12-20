/**
 * Execution runtime adapters — closing the "one runtime adapter" limit.
 *
 * Two adapters ship: fireworks-nexus (default) and openai-compatible (any OpenAI Chat
 * Completions endpoint configured by env). Pinned here:
 *   - listExecutionRuntimes reports both, secret-free, with configured flags and default id;
 *   - SPACECOORD_RUNTIME selects the default; an unknown id is RUNTIME_UNKNOWN (422);
 *   - the openai-compatible adapter without env is RUNTIME_NOT_CONFIGURED (501) naming the
 *     missing variables, never silently falling back to Fireworks;
 *   - with env set, the adapter speaks real HTTP to the configured base URL: path
 *     /chat/completions, bearer key, requested model, response_format json_schema, and it
 *     returns the parsed content with the served model.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  createOpenAiCompatibleRuntime,
  DEFAULT_RUNTIME_ID,
  FIREWORKS_NEXUS_RUNTIME_ID,
  listExecutionRuntimes,
  OPENAI_COMPATIBLE_RUNTIME_ID,
  resolveExecutionRuntime,
  RuntimeConfigError,
} from "../lib/runtime";

interface CapturedRequest {
  url: string;
  authorization: string | null;
  body: Record<string, unknown>;
}

function startStubServer(
  respond: (captured: CapturedRequest) => { status: number; body: unknown },
): Promise<{ baseUrl: string; requests: CapturedRequest[]; close: () => Promise<void> }> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const captured: CapturedRequest = {
        url: req.url ?? "",
        authorization: req.headers.authorization ?? null,
        body,
      };
      requests.push(captured);
      const reply = respond(captured);
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        requests,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

const servers: { close: () => Promise<void> }[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) await server.close();
  }
});

describe("runtime registry", () => {
  it("lists both adapters secret-free with fireworks-nexus as the default", () => {
    const listed = listExecutionRuntimes({ FIREWORKS_API_KEY: "test-key" });
    expect(listed.default_runtime).toBe(FIREWORKS_NEXUS_RUNTIME_ID);
    expect(listed.default_runtime).toBe(DEFAULT_RUNTIME_ID);
    const ids = listed.runtimes.map((runtime) => runtime.id);
    expect(ids).toEqual([FIREWORKS_NEXUS_RUNTIME_ID, OPENAI_COMPATIBLE_RUNTIME_ID]);

    const fireworks = listed.runtimes.find((r) => r.id === FIREWORKS_NEXUS_RUNTIME_ID);
    expect(fireworks?.configured).toBe(true);
    expect(fireworks?.is_default).toBe(true);

    const openai = listed.runtimes.find((r) => r.id === OPENAI_COMPATIBLE_RUNTIME_ID);
    expect(openai?.configured).toBe(false);
    expect(openai?.is_default).toBe(false);
    expect(openai?.note).toContain("SPACECOORD_RUNTIME_OPENAI_BASE_URL");
    // No secret value leaks into the descriptor.
    const serialized = JSON.stringify(listed);
    expect(serialized).not.toContain("test-key");
  });

  it("honours SPACECOORD_RUNTIME as the default selection", () => {
    const listed = listExecutionRuntimes({
      SPACECOORD_RUNTIME: OPENAI_COMPATIBLE_RUNTIME_ID,
      SPACECOORD_RUNTIME_OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
      SPACECOORD_RUNTIME_OPENAI_API_KEY: "k",
      SPACECOORD_RUNTIME_OPENAI_MODEL: "local-model",
    });
    expect(listed.default_runtime).toBe(OPENAI_COMPATIBLE_RUNTIME_ID);
    const openai = listed.runtimes.find((r) => r.id === OPENAI_COMPATIBLE_RUNTIME_ID);
    expect(openai?.configured).toBe(true);
    expect(openai?.is_default).toBe(true);
    expect(openai?.model).toBe("local-model");
  });

  it("rejects an unknown runtime id with RUNTIME_UNKNOWN (422)", () => {
    try {
      resolveExecutionRuntime({}, "not-a-runtime");
      throw new Error("expected resolveExecutionRuntime to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(RuntimeConfigError);
      const configError = error as RuntimeConfigError;
      expect(configError.code).toBe("RUNTIME_UNKNOWN");
      expect(configError.httpStatus).toBe(422);
    }
  });

  it("refuses an unconfigured openai-compatible runtime with RUNTIME_NOT_CONFIGURED (501)", () => {
    try {
      createOpenAiCompatibleRuntime({});
      throw new Error("expected createOpenAiCompatibleRuntime to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(RuntimeConfigError);
      const configError = error as RuntimeConfigError;
      expect(configError.code).toBe("RUNTIME_NOT_CONFIGURED");
      expect(configError.httpStatus).toBe(501);
      expect(configError.message).toContain("SPACECOORD_RUNTIME_OPENAI_BASE_URL");
      expect(configError.details.missing_env).toContain("SPACECOORD_RUNTIME_OPENAI_MODEL");
    }
  });
});

describe("openai-compatible adapter over real HTTP", () => {
  it("speaks the Chat Completions protocol to the configured endpoint and returns parsed content", async () => {
    const server = await startStubServer(() => ({
      status: 200,
      body: {
        id: "chatcmpl-local-1",
        model: "local-model-served",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify({ findings: [{ evidence_index: 0, verdict: "supports", rationale: "Direct." }] }),
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
      },
    }));
    servers.push(server);

    const runtime = createOpenAiCompatibleRuntime({
      SPACECOORD_RUNTIME_OPENAI_BASE_URL: server.baseUrl,
      SPACECOORD_RUNTIME_OPENAI_API_KEY: "local-key",
      SPACECOORD_RUNTIME_OPENAI_MODEL: "local-model",
      SPACECOORD_RUNTIME_OPENAI_PROVIDER: "vllm-local",
      SPACECOORD_RUNTIME_OPENAI_LABEL: "Local vLLM",
    });

    expect(runtime.id).toBe(OPENAI_COMPATIBLE_RUNTIME_ID);
    expect(runtime.provider).toBe("vllm-local");
    expect(runtime.label).toBe("Local vLLM");
    expect(runtime.model).toBe("local-model");

    const response = await runtime.chat.completions.create({
      messages: [
        { role: "system", content: "Be terse." },
        { role: "user", content: "Assess evidence 0." },
      ],
      temperature: 0,
      max_tokens: 200,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "support_assessment_v1",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["findings"],
            properties: { findings: { type: "array" } },
          },
        },
      },
      idempotencyKey: "support-test-1",
    });

    expect(server.requests).toHaveLength(1);
    const request = server.requests[0]!;
    expect(request.url).toBe("/v1/chat/completions");
    expect(request.authorization).toBe("Bearer local-key");
    expect(request.body.model).toBe("local-model");
    expect(request.body.messages).toHaveLength(2);
    expect((request.body.response_format as { type: string }).type).toBe("json_schema");

    expect(response.content).toContain("\"verdict\":\"supports\"");
    expect(response.servedModel).toBe("local-model-served");
    expect(response.usage.totalTokens).toBe(144);
  });
});
