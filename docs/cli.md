# `spacecoord` — the operator CLI

A zero-runtime-dependency Node CLI (Node ≥ 20, pure `node:fetch`) over the same public API
the app itself uses. It lets a technical operator drive the whole lifecycle headless: create a
Goal Space, provision Source Spaces and mandates, upload documents, create tasks, run the
agent on Fireworks Nexus Auto, verify evidence deterministically, record a human acceptance
decision, and export the decision dossier.

```
node cli/spacecoord.mjs --help
```

No install step: `cli/` ships in the repo (`cli/package.json` declares the `spacecoord` bin if
you want `npm link`). Everything below assumes you run it from the repo root.

## Design principles (and where they come from)

Modeled on Factory's `droid exec` and Fireworks' SDK conventions, verified against their docs
(December 2026):

| Principle | What it means here | Source |
|---|---|---|
| Headless-first | Inputs via flags or `--file`, machine output via `--json`, stable exit codes, secrets via env/auth-file. | docs.factory.com/droid-exec/overview |
| Durable state | `run start` returns an execution id you can re-inspect with `run show`; nothing lives only in shell output. | Factory droid sessions; Fireworks execution records |
| One machine protocol | `--json` prints `{ok:true,data}` on stdout; errors print `{ok:false,error}` on stderr with the API error envelope. | Fireworks SDK response shapes |
| Policy visible before spend | `space mandate` shows allowed/denied operations and models; `run start` prints served model + cost after. | droid permission tiers |
| Generated / verified / accepted are separate commands | `run start` → `verify` → `accept` (human, reason required). | SpaceCoord contract (doc 03 §5) |
| Idempotency in the contract | Every mutation carries an `Idempotency-Key` (fresh UUID by default; `--key` to pin/replay). | Fireworks documents no provider-side generation idempotency — ours to own |
| Browserless auth | `auth login` stores a Supabase session at `~/.spacecoord/auth.json` (0600). | `FACTORY_API_KEY` / `FIREWORKS_API_KEY` env patterns |
| Routing + cost as assurance records | Served model vs requested `auto`, provider-reported cost, latency — printed by `run start` and in the Space View. | Fireworks `x-firerouter-served-model` / trace headers |
| Dossier export as a terminal operation | `dossier export` writes `dossier.md` + `dossier.json` from accepted versions only. | SpaceCoord product definition |

## Global options

| Flag | Meaning |
|---|---|
| `--url <base>` | API base URL (env `SPACECOORD_URL`; default `https://space-coordination-chi.vercel.app`). Must be `https://` (plain `http://` is allowed only for localhost). |
| `--json` | Machine output: `{ok:true,data}` on stdout; `{ok:false,error}` on stderr. |
| `--key <id>` | Idempotency-Key for the mutation (default: fresh UUID; reuse to replay a retry). |
| `--timeout <ms>` | Request timeout (default 120000; env `SPACECOORD_TIMEOUT`). |
| `--token <t>` | Bearer token for this invocation (env `SPACECOORD_TOKEN`) — CI-friendly. |
| `--config <file>` | JSON config: `url`, `supabase_url`, `supabase_anon_key`, `demo_token`, `auth_file`, `timeout_ms`. |
| `--env-file <f>` | KEY=VALUE env file (e.g. `.env.local` with `NEXT_PUBLIC_SUPABASE_*`). |
| `--quiet` | Suppress progress/telemetry lines on stderr. |
| `--help` | Per-command help (`spacecoord <cmd> [subcmd] --help`). |

Exit codes: `0` success · `1` domain error (API error envelope on stderr, e.g.
`TASK_TRANSITION_INVALID`, `IDEMPOTENCY_KEY_REUSED`) · `2` usage error (nothing was sent).

## Auth

```bash
# 0. No account yet? Create one (real Supabase Auth user + your own workspace), then you
#    are signed in immediately. --name defaults to the email local part.
node cli/spacecoord.mjs auth signup --email you@example.com --password '***' --env-file .env.local

# 1. Real Supabase Auth session (email + password grant)
node cli/spacecoord.mjs auth login --email you@example.com --password '***' \
  --env-file .env.local        # provides NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY

# 2. Bring your own access token
node cli/spacecoord.mjs auth login --token <supabase-access-token>

# 3. Shared buildathon demo credential (only where the deployment enables it)
node cli/spacecoord.mjs auth login --demo

node cli/spacecoord.mjs auth status
node cli/spacecoord.mjs auth logout
```

The session is saved to `~/.spacecoord/auth.json` (chmod 600; override with
`SPACECOORD_AUTH_FILE`). The token is sent as `Authorization: Bearer <token>` on every
mutating call. `auth login --demo` reads `SPACECOORD_DEMO_TOKEN` from the environment and only
works when the server has `SPACECOORD_DEMO_SESSION_TOKEN` configured — that variable is
currently still set on the production deployment (removal needs a human-approved
`vercel env rm`); the real Supabase account is the primary path either way.

`auth signup` calls `POST /api/v1/auth/signup` (no session required): the server creates
the Supabase Auth user with the service-role key (never exposed to the client), provisions
one personal organization + one human principal, then the CLI performs the same password
grant as `auth login` and stores the session. A brand-new account holds exactly one
capability — `goal.create` — until its first Goal Space is created, which grants the owner
membership that unlocks the rest (tests/signup.pglite.test.ts pins this contract).
Duplicate emails come back as `EMAIL_ALREADY_REGISTERED` (exit 1): use `auth login`.
`auth signup` also prints (and emits in `--json`) the eight one-time recovery codes returned by
the API — they are shown once, so save them.

```bash
# Account recovery (no session required)
node cli/spacecoord.mjs auth forgot-password --email you@example.com
#   → 202 always; prints whether this deployment can send mail (email_delivery_configured)
node cli/spacecoord.mjs auth reset-password --email you@example.com --code XXXXX-XXXXX --password '***'
node cli/spacecoord.mjs auth reset-password --token <reset-token> --password '***'
node cli/spacecoord.mjs auth verify-email --token <verification-token>
```

Recovery codes are the reset path that works without a mail provider; an emailed reset link
(`--token`) and verification links only send when the deployment has `RESEND_API_KEY` set.
Reset secrets work once (`AUTH_TOKEN_INVALID` / `RECOVERY_CODE_INVALID` otherwise).

### `member` — Goal Space roster and per-Source-Space roles

```bash
node cli/spacecoord.mjs member list   --goal <goalId>
node cli/spacecoord.mjs member grant  --goal <goalId> --email person@example.com \
    --role space_lead [--space <sourceSpaceId>]      # omit --space for a goal-wide grant
node cli/spacecoord.mjs member revoke --membership <membershipId>
```

Roles: `owner | space_lead | contributor | reviewer | observer`. A grant without `--space`
covers the whole Goal Space; with `--space` it covers only that Source Space, so the member is
refused (403 `FORBIDDEN`) in sibling spaces and on goal-wide commands. The caller must cover
the target scope with `member.grant`, may not grant a role above its own capabilities
(`details.reason = role_escalation`), and the last goal-wide owner cannot be revoked
(`last_owner`). Cross-tenant ids answer 404; duplicates answer 409.

## Command reference

### `health` — deployment status (anonymous)

```bash
node cli/spacecoord.mjs health
node cli/spacecoord.mjs health --json
```

### `goal` — Goal Spaces

```bash
# create (POST /api/v1/goals; strict schema, unknown fields → 422)
node cli/spacecoord.mjs goal create --title "Evaluate X" --objective "..." \
  --constraint "fictional sources only" --criteria-file goal-criteria.json
node cli/spacecoord.mjs goal create --file goal.json --json

# read one goal
node cli/spacecoord.mjs goal show <goalId>             # plain goal record (session required)
node cli/spacecoord.mjs goal show <goalId> --view      # Space View projection (public read)

# list goals you know by id (no global list route exists)
node cli/spacecoord.mjs goal list --ids <uuid>,<uuid>
node cli/spacecoord.mjs goal list --goal <uuid> --goal <uuid>
```

`--criteria-file` accepts the bare array or `{"definition_of_done":[...]}`;
`definition_of_done` items are `{id, title, mandatory}`.

### `agent` — agent principals

```bash
node cli/spacecoord.mjs agent create --goal <goalId> --name "Vendor review analyst"
# → prints the new agent principal id, which is the mandate subject below
```

Creates an org-scoped agent principal (`POST /api/v1/goals/{goalId}/agents`, capability
`agent.create` — owner only). Use the printed id as `--principal` for `space mandate`; this is
how a self-serve account (which has no seeded agent) issues its first mandate.

### `space` — Source Spaces + mandates

```bash
node cli/spacecoord.mjs space create --goal <goalId> --name "Due Diligence" \
  --purpose "Extract vendor facts." --responsibility "Identify supported evidence."

node cli/spacecoord.mjs space mandate --goal <goalId> --space <spaceId> \
  --principal <agentPrincipalId> \
  --allowed-operation task.read --allowed-operation task.execute \
  --allowed-operation artifact.create --allowed-operation artifact.submit \
  --allowed-model auto
```

Mandate fields: `subject_principal_id` (agent), `allowed_operations`, `denied_operations`,
`allowed_models` (use `auto` for Nexus Auto), optional `expires_at`, optional `scope_json`.
A task must reference a mandate (`mandate_id`) before an agent execution can run on it.

### `document` — PDF upload + extraction

```bash
node cli/spacecoord.mjs document put --goal <goalId> [--space <spaceId>] --file packet.pdf
node cli/spacecoord.mjs document extract --id <documentId>
node cli/spacecoord.mjs document show --id <documentId>
node cli/spacecoord.mjs document list --goal <goalId>
```

`document put` validates locally first: `.pdf` filename, `application/pdf`, `%PDF-` magic,
≤ 10 MB. Extraction is dispatched with the upload; the response reports status + page count.

### `task` — tasks + state machine

```bash
node cli/spacecoord.mjs task create --goal <goalId> --space <spaceId> --file task.json
node cli/spacecoord.mjs task show --id <taskId> --goal <goalId>
node cli/spacecoord.mjs task transition --id <taskId> --to ready [--note "why"]
```

`task.json`: `title` (required), `description`, `mandate_id`, `acceptance_criteria`
(`[{id,title,mandatory}]`), `priority` (`low|normal|high|urgent`), `due_at`,
`assignee_principal_id`. A CLI convenience key `depends_on: ["<taskId>", ...]` is stripped
from the task body and recorded as one required dependency per id via
`POST /api/v1/goals/{goalId}/dependencies`.

Transitions: `ready | in_progress | blocked | submitted | completed | canceled`.
Edges: draft→ready, ready→in_progress, in_progress→submitted|blocked|canceled,
blocked→ready, submitted→completed (requires an accepted artifact version).
Domain errors: `TASK_TRANSITION_INVALID`, `TASK_STILL_BLOCKED`, `TASK_NOT_COMPLETABLE`.

### `run` — agent executions (one real model call through the resolved runtime)

```bash
node cli/spacecoord.mjs run start --task <taskId> --goal <goalId> [--space <spaceId>] [--runtime <id>]
node cli/spacecoord.mjs run show --id <executionId> --goal <goalId>
```

`run start` waits for completion (server budget 60 s; CLI timeout 120 s) and prints the
served model, runtime, provider-reported cost, duration, draft artifact version id and evidence
anchor count. Exit 1 with `EXECUTION_FAILED` when the provider or output validation fails (the
failed execution row is persisted). `--key` replays the recorded chain instead of re-billing.
`--runtime` picks an adapter from `spacecoord runtimes` (default `fireworks-nexus`): an unknown
id answers 422 `RUNTIME_UNKNOWN`, an unconfigured adapter 501 `RUNTIME_NOT_CONFIGURED` naming
the missing env vars, and a mandate whose `scope_json.allowed_runtimes` excludes it 422
`MANDATE_SCOPE_DENIED` — before any provider call, never a silent fallback.

### `verify` — deterministic evidence verification

```bash
node cli/spacecoord.mjs verify --version <versionId>
```

Runs the deterministic check set (`POST /api/v1/artifact-versions/{versionId}/verification-runs`)
and prints per-criterion outcomes (`QUOTE_FOUND`, `PAGE_OUT_OF_RANGE`, …), pass/fail counts
and the evidence-completeness measurement. Result: `passed | failed | inconclusive | error`.
Verification is structural and integrity-bound: a valid anchor proves the quote occurs on the
cited page, and the `EVIDENCE_INTEGRITY` finding re-hashes stored page text against the sha256
recorded at extraction and stored bytes against the upload sha256 (a mismatch fails the run) and
reports freshness from the optional document date (stale > 365 days, undated when absent — never
a failure). It still does not prove the source is true. Exit 0 whenever the check set ran; read
the result for the outcome.

### `runtimes` — execution runtime adapters

```bash
node cli/spacecoord.mjs runtimes
```

Reads `GET /api/v1/runtimes` (public, secret-free): each adapter's id, provider, label, requested
model, whether it is configured in this deployment, whether it is the default, and the missing
environment variables when it is not. On the production deployment `fireworks-nexus` is
configured and `openai-compatible` is listed as not configured.

### `performance` — how agents and humans performed on a goal

```bash
node cli/spacecoord.mjs performance --goal <goalId>
```

Reads `GET /api/v1/goals/{goalId}/performance` (public). Per agent: scope (Source Spaces,
mandates), executions (completed / total, success rate, average duration, provider-reported
cost, tokens, models and runtimes served), artifacts (produced, accepted, acceptance rate) and
evidence anchors recorded. Per human: roles with scope, commands by type, acceptance decisions.
Rates are `n/a` when nothing finished yet (the API returns null, never 0); an acceptance rate is
a record of human decisions, not a quality score.

### `assess` — advisory support assessment

```bash
node cli/spacecoord.mjs assess --version <versionId>
```

Posts `POST /api/v1/artifact-versions/{versionId}/support-assessments` and prints the summary
(`supports | partial | contradicts | unclear` per anchor, overall `mixed | supported |
unsupported | unclear | no_evidence`) with each rationale. Advisory only: it writes
`advisory_assessments`, never `verification_runs`, never changes the deterministic result and
never sets acceptance. `GET` on the same path (and the MCP tool `list_support_assessments`)
lists recorded assessments.

### `accept` — human acceptance decision

```bash
node cli/spacecoord.mjs accept --version <versionId> \
  --decision accepted --reason "All three criteria quote-anchored; scope met." \
  [--verification-run-id <id>] [--goal <goalId>]
```

Decisions: `accepted | revision_requested | rejected`. `--reason` is required (1–4000 chars).
With `--goal`, the CLI refuses `accepted` when the latest verification on the version failed
(`VERIFICATION_FAILED`). The server separately requires the version to be submitted and the
reviewer to be a human principal — agents can never accept.

### `dossier` — decision dossier export

```bash
node cli/spacecoord.mjs dossier export --goal <goalId> [--out dossier.md|dossier.json] \
  [--space <sourceSpaceId>]
```

Assembles the dossier (`POST …/dossier`, session required) then reads it back (public GET)
and writes the markdown rendering plus the full JSON record. Contains only accepted versions
and explicit unresolved items.

### `demo` — one-command full chain on the staged demo task

```bash
node cli/spacecoord.mjs demo --goal <goalId> [--run-id <id>] [--reason "text"] [--no-accept]
```

Steps: execution → submit → deterministic verification → acceptance (explicit reason, only
when verification passed) → dossier assembly + export summary. With a session: authenticated
routes, exactly like `scripts/drive-live-chain.ts`. Without a session: the public
budget-capped demo-run action (execute + submit + verify, never accept), then the dossier
read if one exists. `--run-id` namespaces the idempotency keys (default `demo-<UTC
timestamp>`): re-running the same `--run-id` replays the recorded chain without a second
Fireworks call. Exit 1 (`VERIFICATION_NOT_PASSED`) when verification fails.

## Full lifecycle walkthrough

```bash
export SPACECOORD_URL=https://space-coordination-chi.vercel.app
SC="node cli/spacecoord.mjs"

$SC auth login --email you@example.com --password '***' --env-file .env.local
$SC goal create --title "Evaluate Vendor X" --objective "Evidence-backed assessment" \
    --criteria-file criteria.json --json            # → data.id = GOAL
$SC space create --goal $GOAL --name "Due Diligence" \
    --purpose "Extract vendor facts." --responsibility "Identify evidence." --json  # → SPACE
$SC agent create --goal $GOAL --name "Vendor review analyst" --json   # → AGENT (self-serve)
$SC space mandate --goal $GOAL --space $SPACE --principal $AGENT \
    --allowed-operation task.execute --allowed-operation artifact.create \
    --allowed-operation artifact.submit --allowed-model auto --json
$SC document put --goal $GOAL --space $SPACE --file packet.pdf --json
$SC task create --goal $GOAL --space $SPACE --file task.json --json   # → TASK
$SC task transition --id $TASK --to ready --json
$SC run start --task $TASK --goal $GOAL --json        # → execution + artifact_version
$SC verify --version $VERSION --json
$SC accept --version $VERSION --decision accepted --reason "quote-anchored; scope met" --goal $GOAL
$SC dossier export --goal $GOAL --out dossier.md
```

For the seeded live demo goal the whole chain is one command:

```bash
$SC demo --goal cd3f029c-4824-4b08-a546-de34de4fa2a4
```

## Research notes

- Factory `droid exec`: non-interactive execution with prompts via argument/file/stdin,
  `--output-format text|json`, session ids, permission tiers (`--auto`), `FACTORY_API_KEY`
  for CI — https://docs.factory.com/droid-exec/overview
- Fireworks: OpenAI-compatible base `https://api.fireworks.ai/inference/v1`, `model: "auto"`
  for Nexus Auto, `FIREWORKS_API_KEY` Bearer auth, `x-firerouter-served-model` /
  `x-firerouter-trace-id` response headers (absent on errors), usage/savings reporting API,
  exponential backoff on 429/5xx, and no documented provider-side generation idempotency —
  hence the app-level `Idempotency-Key` contract this CLI honours.
  https://docs.fireworks.ai
