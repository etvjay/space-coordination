/**
 * Tests for the visibility CLI commands: `runtimes`, `performance`, `assess`, and the
 * `run start --runtime` flag. In-process with a canned fetch queue (no network).
 */

import { describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import { runCommand } from "../cli/spacecoord.mjs";

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function captureStream(): { stream: NodeJS.WriteStream; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  return { stream: stream as unknown as NodeJS.WriteStream, text: () => chunks.join("") };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

const GOAL_ID = "acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02";
const VERSION_ID = "51418984-70fc-4005-8ddb-21ee4440bf52";
const TASK_ID = "969cc920-cf31-4605-ba2f-7bdd90740783";
const SPACE_ID = "062fd26b-4b12-46eb-9e21-d7f690651ce8";

async function cli(argv: string[], entries: Response[]) {
  const calls: Call[] = [];
  const out = captureStream();
  const err = captureStream();
  const fetchImpl = async (url: unknown, init: any): Promise<Response> => {
    calls.push({
      method: String(init?.method ?? "GET"),
      url: String(url),
      headers: { ...(init?.headers ?? {}) },
      body: init?.body,
    });
    const next = entries.shift();
    if (!next) throw new Error(`unexpected request: ${String(init?.method)} ${String(url)}`);
    return next;
  };
  const code = await runCommand(argv, {
    fetchImpl,
    stdout: out.stream,
    stderr: err.stream,
    env: { SPACECOORD_AUTH_FILE: "/nonexistent/auth.json" },
  });
  return { code, out: out.text(), err: err.text(), calls };
}

describe("spacecoord runtimes", () => {
  it("lists configured and unconfigured adapters from the public endpoint", async () => {
    const { code, out, calls } = await cli(["runtimes", "--quiet"], [
      jsonResponse(200, {
        default_runtime: "fireworks-nexus",
        runtimes: [
          {
            id: "fireworks-nexus",
            provider: "fireworks",
            label: "Fireworks Nexus (auto router)",
            model: "auto",
            configured: true,
            is_default: true,
            note: null,
          },
          {
            id: "openai-compatible",
            provider: "openai-compatible",
            label: "OpenAI-compatible runtime",
            model: "(not configured)",
            configured: false,
            is_default: false,
            note: "Set SPACECOORD_RUNTIME_OPENAI_BASE_URL, SPACECOORD_RUNTIME_OPENAI_API_KEY.",
          },
        ],
      }),
    ]);
    expect(code).toBe(0);
    expect(calls[0]!.url).toContain("/api/v1/runtimes");
    expect(out).toContain("default runtime: fireworks-nexus");
    expect(out).toContain("fireworks-nexus");
    expect(out).toContain("not configured");
    expect(out).toContain("openai-compatible");
  });
});

describe("spacecoord performance", () => {
  it("prints per-agent and per-human rows with null rates shown as n/a", async () => {
    const { code, out, calls } = await cli(
      ["performance", "--goal", GOAL_ID, "--quiet"],
      [
        jsonResponse(200, {
          goal_id: GOAL_ID,
          backend: "supabase",
          simulated: false,
          note: "computed from stored rows only",
          agents: [
            {
              principal_id: "10000000-0000-4000-8000-000000000012",
              display_name: "Due Diligence Agent",
              scope: {
                source_space_names: ["Due Diligence"],
                mandates_total: 1,
                mandates_active: 1,
              },
              executions: {
                total: 0,
                completed: 0,
                failed: 0,
                success_rate: null,
                avg_duration_ms: null,
                total_cost_usd: 0,
                runtimes_served: [],
                models_served: [],
              },
              artifacts: {
                versions_produced: 0,
                accepted: 0,
                acceptance_rate: null,
              },
              evidence_anchors_recorded: 0,
            },
          ],
          humans: [
            {
              principal_id: "10000000-0000-4000-8000-000000000011",
              display_name: "Demo Owner",
              roles: [{ role: "owner", scope: "goal", source_space_name: null }],
              commands: { total: 3, by_type: {} },
              acceptance_decisions: {
                accepted: 0,
                revision_requested: 0,
                rejected: 0,
                total: 0,
              },
            },
          ],
        }),
      ],
    );
    expect(code).toBe(0);
    expect(calls[0]!.url).toContain(`/api/v1/goals/${GOAL_ID}/performance`);
    expect(out).toContain("agent Due Diligence Agent");
    expect(out).toContain("success_rate n/a");
    expect(out).toContain("acceptance_rate n/a");
    expect(out).toContain("human Demo Owner");
    expect(out).toContain("acceptance decisions 0");
  });
});

describe("spacecoord assess", () => {
  it("posts an empty body and prints verdicts with the advisory note", async () => {
    const { code, out, calls } = await cli(["assess", "--version", VERSION_ID, "--quiet"], [
      jsonResponse(201, {
        data: {
          assessment: {
            id: "fccba026-f9be-4f09-873a-9e2af06bcab0",
            artifact_version_id: VERSION_ID,
            runtime_id: "fireworks-nexus",
            model: "deepseek-v4p1-flash-1214-ultrafast",
            summary: "mixed",
            findings: [
              {
                evidence_index: 0,
                criterion_id: "data_residency",
                criterion_title: "Data residency options",
                verdict: "partial",
                rationale: "Relevant but does not establish residency options.",
              },
            ],
          },
          note: "Advisory only: recorded separately from verification and never sets acceptance.",
        },
      }),
    ]);
    expect(code).toBe(0);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toContain(
      `/api/v1/artifact-versions/${VERSION_ID}/support-assessments`,
    );
    expect(calls[0]!.body).toBe("{}");
    expect(out).toContain("summary");
    expect(out).toContain("mixed");
    expect(out).toContain("[partial] Data residency options");
    expect(out).toContain("Advisory only");
  });
});

describe("spacecoord run start --runtime", () => {
  it("sends runtime_id in the execution body and prints the runtime that served it", async () => {
    const { code, out, calls } = await cli(
      [
        "run",
        "start",
        "--task",
        TASK_ID,
        "--goal",
        GOAL_ID,
        "--space",
        SPACE_ID,
        "--runtime",
        "fireworks-nexus",
        "--quiet",
      ],
      [
        jsonResponse(201, {
          data: {
            execution: {
              id: "df3d7530-2138-4eed-b604-70c8a826434b",
              status: "completed",
              provider: "fireworks",
              runtime_id: "fireworks-nexus",
              model: "deepseek-v4p1-flash-1214-ultrafast",
              cost_usd: 0.0133,
              duration_ms: 4802,
              execution_mode: "inline",
            },
            artifact_version: {
              id: VERSION_ID,
              version_number: 1,
              status: "submitted",
            },
            evidence_ids: ["e1", "e2"],
          },
        }),
      ],
    );
    expect(code).toBe(0);
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ runtime_id: "fireworks-nexus" });
    expect(out).toContain("runtime fireworks-nexus");
  });
});
