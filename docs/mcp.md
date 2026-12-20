# spacecoord-mcp — an MCP server over the SpaceCoord public API

`mcp/spacecoord-mcp.mjs` is a zero-dependency Model Context Protocol server (stdio,
newline-delimited JSON-RPC 2.0) that lets an MCP client — Claude Desktop, an IDE agent, any
host — read a Goal Space and, when the operator opts in, act on it. It adds no privilege:
every call goes through the same HTTP routes the web app and the CLI use, with the same
bearer session and the same server-side authorization (tenant isolation → 404, per-Source-Space
roles → 403, no role escalation, verification gate).

```bash
node mcp/spacecoord-mcp.mjs
```

Client configuration (example, Claude Desktop `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "spacecoord": {
      "command": "node",
      "args": ["/absolute/path/to/repo/mcp/spacecoord-mcp.mjs"],
      "env": {
        "SPACECOORD_API_URL": "https://space-coordination-chi.vercel.app",
        "SPACECOORD_TOKEN": "<access token from `spacecoord auth login`>",
        "SPACECOORD_MCP_WRITES": "0"
      }
    }
  }
}
```

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `SPACECOORD_API_URL` | `https://space-coordination-chi.vercel.app` | API origin |
| `SPACECOORD_TOKEN` | unset | Access token (a session). Required for session and write tools |
| `SPACECOORD_MCP_WRITES` | `0` | Set `1` to enable the three mutating tools |
| `SPACECOORD_MCP_TIMEOUT_MS` | `60000` | Per-request timeout |

## Tools

| Tool | Auth | What it does |
|---|---|---|
| `get_space_view` | none (public) | Goal, topology (spaces, tasks, blocked flags), open requests, agent execution feed with model, latency, cost, verification outcome |
| `get_dossier` | none (public) | Decision dossier: per-criterion quotes from accepted versions, unresolved items, human decisions |
| `list_events` | none (public) | Append-only event log, with `since` catch-up and `limit` |
| `get_performance` | none (public) | Per-agent and per-human performance for a Goal Space from stored rows: scope, executions, success rate, cost, models/runtimes, artifacts, acceptance rate, commands, decisions. Null rates when nothing finished yet |
| `list_runtimes` | none (public) | Execution runtime adapters, whether each is configured, and the default id (secret-free) |
| `list_support_assessments` | none (public) | Advisory support assessments for an artifact version: model verdict per evidence anchor with rationale; advisory only, never changes verification or acceptance |
| `get_session` | session | Principal, organization, email verification, capabilities, grants, owned Goal Spaces |
| `list_memberships` | session | Roster with role and scope (`source_space_id` null = whole goal) |
| `create_task` | session + `SPACECOORD_MCP_WRITES=1` | Create a task in a Source Space (fresh `Idempotency-Key` per call) |
| `transition_task` | session + `SPACECOORD_MCP_WRITES=1` | Move a task; the server state machine refuses illegal transitions |
| `grant_membership` | session + `SPACECOORD_MCP_WRITES=1` | Grant a role goal-wide or scoped to a Source Space; escalation and last-owner rules apply |

## Least privilege, by default

- **Read-only without a credential.** The six public tools work with no token because the
  Space View, dossier, event log, performance projection, runtime list and advisory assessments
  are public projections by design. The new tools are reads only, so the MCP server adds no
  privilege: the three mutating tools are still the only writes and still need the session and
  the opt-in.
- **Writes need two things**: a session (`SPACECOORD_TOKEN`) *and* the operator's
  `SPACECOORD_MCP_WRITES=1`. Without the token the tool answers "needs a session"; with a token
  but no opt-in it answers "writes are disabled" and sends nothing. The test suite asserts
  both cases send zero requests.
- **No acceptance tool.** Accepting work is human-only in this product; the server does not
  expose it, and the API refuses agent acceptance anyway.
- **No secrets on stdout.** Responses are the API's JSON envelopes; the token is only ever in
  the `Authorization` header of the outbound request.

## Tests

`tests/mcp.test.ts` spawns the real server, speaks the protocol over its stdio and points it
at a local stub HTTP server: handshake, tool list, public read with no `Authorization`
header, `list_events` query string, the two refusal paths (no request leaves the process), and
an opted-in `create_task` asserted for method, path, bearer header, a UUID `Idempotency-Key`
and body. The live check (2026-12-20) ran `initialize`, `tools/list` and `get_space_view`
against production's demo goal and returned the public projection.

## Limits

- stdio transport only (no HTTP/SSE transport, no OAuth flow): the token is an operator-supplied
  env var.
- The tools mirror the public API; there is no `get_task` (the API has no task-by-id read —
  read tasks out of `get_space_view`'s topology).
- Not published to npm: run it from the repo with `node`.
