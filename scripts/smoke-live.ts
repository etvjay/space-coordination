#!/usr/bin/env node
/**
 * Optional LIVE Fireworks smoke test — NOT run by vitest, NOT run in CI.
 *
 * Cost: one tiny JSON-schema-constrained chat completion. Observed router cost on this
 * account is on the order of $0.00004-$0.0004 per call depending on the served model and
 * token usage. Do not run it in loops.
 *
 * Usage:
 *   FIREWORKS_API_KEY=... [FIREWORKS_MODEL=auto] [FIREWORKS_BASE_URL=...] \
 *     node scripts/smoke-live.ts
 *
 * With no FIREWORKS_API_KEY the script prints a skipped notice and exits 0. In CI it
 * refuses to call the provider unless ALLOW_LIVE_SMOKE=1 is explicitly set.
 * The API key is read from env only and never printed.
 */

import {
  createFireworksClientFromEnv,
  jsonSchemaResponseFormat,
} from "../lib/fireworks/client.ts";

const env = process.env;

if (!env.FIREWORKS_API_KEY || env.FIREWORKS_API_KEY.trim() === "") {
  console.log(
    JSON.stringify(
      {
        skipped: true,
        reason: "FIREWORKS_API_KEY is not set",
        note: "Optional live smoke test; no API call was made.",
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (env.CI && env.ALLOW_LIVE_SMOKE !== "1") {
  console.log(
    JSON.stringify(
      {
        skipped: true,
        reason: "CI is set; live smoke is disabled unless ALLOW_LIVE_SMOKE=1",
        note: "Optional live smoke test; no API call was made.",
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const client = createFireworksClientFromEnv(env);

const smokeSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ok: { type: "boolean" },
    note: { type: "string" },
  },
  required: ["ok", "note"],
};

try {
  const result = await client.chat.completions.create({
    temperature: 0,
    max_tokens: 120,
    response_format: jsonSchemaResponseFormat("spacecoord_smoke_v1", smokeSchema),
    idempotencyKey: `smoke-${crypto.randomUUID()}`,
    messages: [
      {
        role: "system",
        content:
          "Return a JSON object with ok=true and a short note stating this is a SpaceCoord smoke test. Return only the JSON object.",
      },
      {
        role: "user",
        content: "SpaceCoord live smoke test. Reply with the requested JSON only.",
      },
    ],
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        provider_request_id: result.providerRequestId,
        requested_model: result.requestedModel,
        served_model: result.servedModel,
        served_model_source: result.servedModelSource,
        usage_cost_usd: result.usage.costUsd,
        prompt_tokens: result.usage.promptTokens,
        completion_tokens: result.usage.completionTokens,
        finish_reason: result.finishReason,
        latency_ms: result.latencyMs,
        attempts: result.attempts,
        content_preview: result.content.slice(0, 200),
        note: "One live call; approx. $0.00004-$0.0004 at observed rates. Not run in CI.",
      },
      null,
      2,
    ),
  );
} catch (error) {
  const safe =
    error instanceof Error
      ? { name: error.name, message: error.message, code: (error as { code?: string }).code }
      : { name: "UnknownError", message: "Live smoke failed" };
  console.error(JSON.stringify({ ok: false, error: safe }, null, 2));
  process.exitCode = 1;
}
