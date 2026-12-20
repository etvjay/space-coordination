/**
 * Tests for mcp/spacecoord-mcp.mjs — the zero-dependency MCP server over the public API.
 *
 * Spawns the real server process, speaks newline-delimited JSON-RPC over its stdio, and points
 * SPACECOORD_API_URL at a local stub HTTP server so every outbound request is asserted:
 * path, method, Authorization header, Idempotency-Key, body. Covers the handshake, the tool
 * list, the least-privilege defaults (no token → session tools refused; no opt-in → write
 * tools refused), a public read that needs no credential, and an opted-in write.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { join } from "node:path";

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

const GOAL = "cd3f029c-4824-4b08-a546-de34de4fa2a4";
const SPACE = "89fed8eb-77e1-47e0-8b68-59bf7c6ffd8e";
const TASK = "4f4ab94f-f725-4637-b5dc-2f6939f2d530";

let server: Server;
let baseUrl = "";
const seen: Seen[] = [];

function reply(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const url = req.url || "";
      seen.push({ method: req.method || "GET", url, headers: req.headers, body });
      if (url === `/api/v1/goals/${GOAL}/space-view`) {
        reply(res, 200, { data: { goal: { id: GOAL, title: "Northstar evaluation" }, topology: { tasks: [] } } });
        return;
      }
      if (url === `/api/v1/goals/${GOAL}/events?since=2026-12-01T00%3A00%3A00Z&limit=5`) {
        reply(res, 200, { data: { events: [] } });
        return;
      }
      if (url === `/api/v1/goals/${GOAL}/performance`) {
        reply(res, 200, { goal_id: GOAL, backend: "mock", simulated: true, agents: [], humans: [] });
        return;
      }
      if (url === "/api/v1/runtimes") {
        reply(res, 200, { default_runtime: "fireworks-nexus", runtimes: [] });
        return;
      }
      if (url === `/api/v1/artifact-versions/${GOAL}/support-assessments`) {
        reply(res, 200, { data: { assessments: [] } });
        return;
      }
      if (url === `/api/v1/auth/session`) {
        reply(res, 200, { data: { principal_id: "p1", organization_id: "o1", email_verified: true } });
        return;
      }
      if (url === `/api/v1/goals/${GOAL}/source-spaces/${SPACE}/tasks` && req.method === "POST") {
        reply(res, 201, { data: { id: TASK, title: (body as { title?: string })?.title } });
        return;
      }
      reply(res, 404, { error: { code: "GOAL_NOT_FOUND", message: "not found or not visible" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

interface McpSession {
  request: (method: string, params?: unknown) => Promise<any>;
  notify: (method: string, params?: unknown) => void;
  close: () => void;
}

function startServer(env: Record<string, string>): McpSession {
  const child: ChildProcessByStdio<Writable, Readable, Readable> = spawn(
    process.execPath,
    [join(process.cwd(), "mcp", "spacecoord-mcp.mjs")],
    {
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", SPACECOORD_API_URL: baseUrl, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let nextId = 1;
  const pending = new Map<number, (message: any) => void>();
  const rl = createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const resolver = pending.get(message.id);
    if (resolver) {
      pending.delete(message.id);
      resolver(message);
    }
  });
  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    close() {
      rl.close();
      child.kill();
    },
  };
}

function textOf(result: any): string {
  return result?.content?.[0]?.text ?? "";
}

describe("spacecoord-mcp", () => {
  it("handshakes, lists the tools and reads a public projection without any credential", async () => {
    seen.length = 0;
    const mcp = startServer({});
    try {
      const init = await mcp.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "vitest", version: "1.0.0" },
      });
      expect(init.result.protocolVersion).toBe("2025-06-18");
      expect(init.result.serverInfo).toEqual({ name: "spacecoord-mcp", version: "0.1.0" });
      expect(init.result.capabilities.tools).toBeDefined();
      mcp.notify("notifications/initialized");

      const list = await mcp.request("tools/list");
      const names = list.result.tools.map((t: any) => t.name).sort();
      expect(names).toEqual([
        "create_task",
        "get_dossier",
        "get_performance",
        "get_session",
        "get_space_view",
        "grant_membership",
        "list_events",
        "list_memberships",
        "list_runtimes",
        "list_support_assessments",
        "transition_task",
      ]);
      for (const tool of list.result.tools) {
        expect(tool.description.length).toBeGreaterThan(20);
        expect(tool.inputSchema.type).toBe("object");
      }

      const call = await mcp.request("tools/call", { name: "get_space_view", arguments: { goal_id: GOAL } });
      expect(call.result.isError).toBe(false);
      const payload = JSON.parse(textOf(call.result));
      expect(payload.status).toBe(200);
      expect(payload.body.data.goal.title).toBe("Northstar evaluation");
      expect(seen).toHaveLength(1);
      expect(seen[0]!.url).toBe(`/api/v1/goals/${GOAL}/space-view`);
      expect(seen[0]!.headers.authorization).toBeUndefined();

      const events = await mcp.request("tools/call", {
        name: "list_events",
        arguments: { goal_id: GOAL, since: "2026-12-01T00:00:00Z", limit: 5 },
      });
      expect(events.result.isError).toBe(false);
      expect(seen[1]!.url).toBe(`/api/v1/goals/${GOAL}/events?since=2026-12-01T00%3A00%3A00Z&limit=5`);

      const perf = await mcp.request("tools/call", { name: "get_performance", arguments: { goal_id: GOAL } });
      expect(perf.result.isError).toBe(false);
      expect(seen[2]!.url).toBe(`/api/v1/goals/${GOAL}/performance`);

      const runtimes = await mcp.request("tools/call", { name: "list_runtimes", arguments: {} });
      expect(runtimes.result.isError).toBe(false);
      expect(seen[3]!.url).toBe("/api/v1/runtimes");

      const assessments = await mcp.request("tools/call", {
        name: "list_support_assessments",
        arguments: { version_id: GOAL },
      });
      expect(assessments.result.isError).toBe(false);
      expect(seen[4]!.url).toBe(`/api/v1/artifact-versions/${GOAL}/support-assessments`);
    } finally {
      mcp.close();
    }
  });

  it("refuses session tools without a token and write tools without the opt-in", async () => {
    seen.length = 0;
    const mcp = startServer({});
    try {
      const noToken = await mcp.request("tools/call", { name: "get_session", arguments: {} });
      expect(noToken.result.isError).toBe(true);
      expect(textOf(noToken.result)).toContain("SPACECOORD_TOKEN");
      expect(seen).toHaveLength(0);

      const unknown = await mcp.request("tools/call", { name: "accept_everything", arguments: {} });
      expect(unknown.result.isError).toBe(true);
      expect(textOf(unknown.result)).toContain("Unknown tool");

      const missing = await mcp.request("nope/method");
      expect(missing.error.code).toBe(-32601);
    } finally {
      mcp.close();
    }

    // With a session but without the opt-in, a write tool explains the flag and sends nothing.
    seen.length = 0;
    const withToken = startServer({ SPACECOORD_TOKEN: "test-token-not-a-real-jwt" });
    try {
      const noOptIn = await withToken.request("tools/call", {
        name: "create_task",
        arguments: { goal_id: GOAL, source_space_id: SPACE, title: "Write without opt-in" },
      });
      expect(noOptIn.result.isError).toBe(true);
      expect(textOf(noOptIn.result)).toContain("SPACECOORD_MCP_WRITES=1");
      expect(seen).toHaveLength(0);
    } finally {
      withToken.close();
    }
  });

  it("uses the bearer session and a fresh Idempotency-Key when a write is opted in", async () => {
    seen.length = 0;
    const mcp = startServer({ SPACECOORD_TOKEN: "test-token-not-a-real-jwt", SPACECOORD_MCP_WRITES: "1" });
    try {
      const session = await mcp.request("tools/call", { name: "get_session", arguments: {} });
      expect(session.result.isError).toBe(false);
      expect(seen[0]!.headers.authorization).toBe("Bearer test-token-not-a-real-jwt");
      expect(seen[0]!.headers["idempotency-key"]).toBeUndefined();

      const created = await mcp.request("tools/call", {
        name: "create_task",
        arguments: { goal_id: GOAL, source_space_id: SPACE, title: "Agent-filed task", priority: "high" },
      });
      expect(created.result.isError).toBe(false);
      expect(seen).toHaveLength(2);
      const write = seen[1]!;
      expect(write.method).toBe("POST");
      expect(write.url).toBe(`/api/v1/goals/${GOAL}/source-spaces/${SPACE}/tasks`);
      expect(write.headers.authorization).toBe("Bearer test-token-not-a-real-jwt");
      expect(String(write.headers["idempotency-key"])).toMatch(/^[0-9a-f-]{36}$/);
      expect(write.body).toEqual({ title: "Agent-filed task", priority: "high" });

      // A 404 from the API is surfaced as isError with the server's error envelope intact.
      const missing = await mcp.request("tools/call", {
        name: "grant_membership",
        arguments: { goal_id: "00000000-0000-4000-8000-000000000001", email: "a@b.co", role: "observer" },
      });
      expect(missing.result.isError).toBe(true);
      expect(JSON.parse(textOf(missing.result)).body.error.code).toBe("GOAL_NOT_FOUND");
    } finally {
      mcp.close();
    }
  });
});
