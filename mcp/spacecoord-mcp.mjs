#!/usr/bin/env node
/**
 * spacecoord-mcp — a zero-dependency MCP server (stdio, JSON-RPC 2.0) over the SpaceCoord
 * public API. It adds no privilege: every call goes through the same HTTP routes the web app
 * and the CLI use, with the same bearer session and the same server-side authorization.
 *
 *   node mcp/spacecoord-mcp.mjs
 *
 * Environment:
 *   SPACECOORD_API_URL   default https://space-coordination-chi.vercel.app
 *   SPACECOORD_TOKEN     Supabase access token (a session from `spacecoord auth login`)
 *   SPACECOORD_MCP_WRITES  "1" to enable the mutating tools. Off by default: an MCP client
 *                        can read the public projection without any credential, but cannot
 *                        create tasks or change roles until the operator opts in AND supplies
 *                        a token. Least privilege by default.
 *   SPACECOORD_MCP_TIMEOUT_MS  per-request timeout, default 60000
 *
 * Tools:
 *   read (public, no token):   get_space_view, get_dossier, list_events
 *   read (session):            get_session, list_memberships
 *   write (session + opt-in):  create_task, transition_task, grant_membership
 *
 * Human gate: nothing here accepts work, signs, or moves money. Acceptance stays a human
 * decision in the console; this server cannot perform it.
 */

import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const API_URL = (process.env.SPACECOORD_API_URL || "https://space-coordination-chi.vercel.app").replace(/\/+$/, "");
const TOKEN = process.env.SPACECOORD_TOKEN || null;
const WRITES_ENABLED = process.env.SPACECOORD_MCP_WRITES === "1";
const TIMEOUT_MS = Number(process.env.SPACECOORD_MCP_TIMEOUT_MS || 60000);
const SERVER_INFO = { name: "spacecoord-mcp", version: "0.1.0" };
const DEFAULT_PROTOCOL = "2025-06-18";

const UUID = { type: "string", format: "uuid", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" };

const TOOLS = [
  {
    name: "get_space_view",
    description:
      "Read a Goal Space's public projection: goal, topology (source spaces, tasks with status and blocked flags), open coordination requests, and the agent execution feed with model, latency, cost and verification outcome. No credential needed; this is the same read-only view a guest sees.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["goal_id"],
      properties: { goal_id: UUID },
    },
    kind: "public",
    path: (a) => `/api/v1/goals/${a.goal_id}/space-view`,
  },
  {
    name: "get_dossier",
    description:
      "Read the decision dossier for a Goal Space: per-criterion evidence composed only from accepted artifact versions (quote, document, page), the explicit list of unresolved items, and human decisions. Structural verification is not a truth certificate; the dossier says so.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["goal_id"],
      properties: { goal_id: UUID },
    },
    kind: "public",
    path: (a) => `/api/v1/goals/${a.goal_id}/dossier`,
  },
  {
    name: "get_performance",
    description:
      "Read how agents and humans performed on a Goal Space, computed from stored rows only: per agent (scope, mandates, executions, success rate, average duration, provider-reported cost, models and runtimes served, artifacts produced and accepted, acceptance rate, evidence anchors recorded) and per human (roles with scope, commands by type, acceptance decisions). Rates are null when nothing finished yet, never zero for missing data; an acceptance rate is a record of human decisions, not a quality score.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["goal_id"],
      properties: { goal_id: UUID },
    },
    kind: "public",
    path: (a) => `/api/v1/goals/${a.goal_id}/performance`,
  },
  {
    name: "list_runtimes",
    description:
      "List the execution runtime adapters this deployment knows (fireworks-nexus, openai-compatible), whether each is configured, and which is the default. Secret-free. An unconfigured adapter answers 501 RUNTIME_NOT_CONFIGURED when an execution asks for it; there is no silent fallback.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    kind: "public",
    path: () => `/api/v1/runtimes`,
  },
  {
    name: "list_support_assessments",
    description:
      "Read the advisory support assessments recorded for an artifact version (newest first): a model-assisted verdict per evidence anchor (supports | partial | contradicts | unclear) with a rationale. Advisory only: stored separately from verification, never changes the deterministic result, never sets acceptance.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["version_id"],
      properties: { version_id: UUID },
    },
    kind: "public",
    path: (a) => `/api/v1/artifact-versions/${a.version_id}/support-assessments`,
  },
  {
    name: "list_events",
    description:
      "Read the append-only domain event log for a Goal Space (who did what, when). Supports catch-up with `since`.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["goal_id"],
      properties: {
        goal_id: UUID,
        since: { type: "string", description: "ISO-8601 timestamp; only events after this instant" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
    },
    kind: "public",
    path: (a) => {
      const q = new URLSearchParams();
      if (a.since) q.set("since", a.since);
      if (a.limit) q.set("limit", String(a.limit));
      const s = q.toString();
      return `/api/v1/goals/${a.goal_id}/events${s ? `?${s}` : ""}`;
    },
  },
  {
    name: "get_session",
    description: "Describe the session behind SPACECOORD_TOKEN: principal, organization, email verification, capabilities, role grants and owned Goal Spaces.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    kind: "session",
    path: () => `/api/v1/auth/session`,
  },
  {
    name: "list_memberships",
    description: "List a Goal Space's roster: active and revoked memberships with their role and scope (source_space_id null = whole goal). Requires a session that can read the goal.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["goal_id"],
      properties: { goal_id: UUID },
    },
    kind: "session",
    path: (a) => `/api/v1/goals/${a.goal_id}/memberships`,
  },
  {
    name: "create_task",
    description:
      "Create a task inside a Source Space. Needs a session with write capability there and SPACECOORD_MCP_WRITES=1. A mandate_id is required for an agent execution to run on the task. Sends a fresh Idempotency-Key.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["goal_id", "source_space_id", "title"],
      properties: {
        goal_id: UUID,
        source_space_id: UUID,
        title: { type: "string", minLength: 1, maxLength: 200 },
        description: { type: "string", maxLength: 10000 },
        mandate_id: UUID,
        priority: { type: "string", enum: ["low", "normal", "high", "urgent"] },
      },
    },
    kind: "write",
    method: "POST",
    path: (a) => `/api/v1/goals/${a.goal_id}/source-spaces/${a.source_space_id}/tasks`,
    body: (a) => {
      const b = { title: a.title };
      if (a.description !== undefined) b.description = a.description;
      if (a.mandate_id !== undefined) b.mandate_id = a.mandate_id;
      if (a.priority !== undefined) b.priority = a.priority;
      return b;
    },
  },
  {
    name: "transition_task",
    description:
      "Move a task to another status (ready, in_progress, blocked, submitted, completed, canceled). The server's state machine refuses illegal transitions; the reply carries the reason. Needs a session with write capability and SPACECOORD_MCP_WRITES=1.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["task_id", "status"],
      properties: {
        task_id: UUID,
        status: { type: "string", enum: ["ready", "in_progress", "blocked", "submitted", "completed", "canceled"] },
        note: { type: "string", maxLength: 2000 },
      },
    },
    kind: "write",
    method: "POST",
    path: (a) => `/api/v1/tasks/${a.task_id}/transition`,
    body: (a) => {
      const b = { status: a.status };
      if (a.note !== undefined) b.note = a.note;
      return b;
    },
  },
  {
    name: "grant_membership",
    description:
      "Grant a role (owner, space_lead, contributor, reviewer, observer) to a person of the same organization, goal-wide or scoped to one Source Space. The server refuses escalation above the caller's own capabilities and refuses the last owner's revocation. Needs a session with member.grant and SPACECOORD_MCP_WRITES=1.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["goal_id", "email", "role"],
      properties: {
        goal_id: UUID,
        email: { type: "string", format: "email" },
        role: { type: "string", enum: ["owner", "space_lead", "contributor", "reviewer", "observer"] },
        source_space_id: UUID,
      },
    },
    kind: "write",
    method: "POST",
    path: (a) => `/api/v1/goals/${a.goal_id}/memberships`,
    body: (a) => {
      const b = { email: a.email, role: a.role };
      if (a.source_space_id !== undefined) b.source_space_id = a.source_space_id;
      return b;
    },
  },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

async function callTool(name, args) {
  const tool = BY_NAME.get(name);
  if (!tool) {
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }
  if (tool.kind !== "public" && !TOKEN) {
    return {
      content: [
        {
          type: "text",
          text: `${name} needs a session. Set SPACECOORD_TOKEN to an access token from \`spacecoord auth login\` (or the /signin page), then restart the server.`,
        },
      ],
      isError: true,
    };
  }
  if (tool.kind === "write" && !WRITES_ENABLED) {
    return {
      content: [
        {
          type: "text",
          text: `${name} is a write tool and writes are disabled. Start the server with SPACECOORD_MCP_WRITES=1 (and SPACECOORD_TOKEN set) to allow it.`,
        },
      ],
      isError: true,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers = { accept: "application/json" };
    if (tool.kind !== "public") headers.authorization = `Bearer ${TOKEN}`;
    if (tool.body) headers["content-type"] = "application/json";
    if (tool.kind === "write") headers["idempotency-key"] = randomUUID();
    const response = await fetch(`${API_URL}${tool.path(args || {})}`, {
      method: tool.method || "GET",
      headers,
      body: tool.body ? JSON.stringify(tool.body(args || {})) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text };
    }
    const out = { status: response.status, ok: response.ok, body: payload };
    return {
      content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
      isError: !response.ok,
    };
  } catch (error) {
    const message = error?.name === "AbortError" ? `request timed out after ${TIMEOUT_MS}ms` : String(error?.message || error);
    return { content: [{ type: "text", text: `Request to ${API_URL} failed: ${message}` }], isError: true };
  } finally {
    clearTimeout(timer);
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    const requested = params?.protocolVersion;
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: typeof requested === "string" && requested ? requested : DEFAULT_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "Read-only by default. get_space_view, get_dossier and list_events need no credential; session tools need SPACECOORD_TOKEN; write tools also need SPACECOORD_MCP_WRITES=1. Acceptance of work is human-only and not exposed here.",
      },
    };
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      },
    };
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    const result = await callTool(name, args);
    return { jsonrpc: "2.0", id, result };
  }
  if (isNotification) return null;
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

function start() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let inFlight = 0;
  let closing = false;
  const maybeExit = () => {
    if (closing && inFlight === 0) process.exit(0);
  };
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    inFlight += 1;
    (async () => {
      try {
        const reply = await handle(message);
        if (reply) send(reply);
      } catch (error) {
        if (message && message.id !== undefined) {
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String(error?.message || error) } });
        }
      } finally {
        inFlight -= 1;
        maybeExit();
      }
    })();
  });
  // A client may send a request and close stdin immediately (piped use). Finish in-flight
  // requests and flush their replies before exiting; never exit mid-response.
  rl.on("close", () => {
    closing = true;
    maybeExit();
  });
}

start();
