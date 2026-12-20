# Space Coordination (working name)

A coordination and assurance layer for work performed by multiple humans and AI agents across
independent workspaces and execution systems. It makes responsibility, handoffs, dependencies,
evidence and acceptance inspectable against a shared outcome.

> **Status: building.** Fireworks Ultra-fast Buildathon entry (Dec 14–20, 2026).
> Nothing on this repository is a finished capability until `docs/implementation/release-evidence.md`
> says so. Capabilities not demonstrated by a working run are labelled planned, mocked or unavailable.

> **Live: <https://space-coordination-chi.vercel.app>** — **LIVE mode** since 2026-12-17
> (`GET /api/health` → `"mode":"live"`): Supabase Postgres (21 tables, RLS on all), private
> Storage bucket, PDF extraction, Fireworks Nexus Auto (`model: "auto"`).
> Real-document case (**Evaluate Pegasystems Inc. — public DPA**):
> **<https://space-coordination-chi.vercel.app/view/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02>** —
> public guest Space View of a Goal Space whose only source document is Pegasystems' own published
> Data Processing Addendum (Revised August 2024, 23 pages, source URL and sha256 in
> `demo-fixtures/real-vendor-case.json`). Dossier:
> **<https://space-coordination-chi.vercel.app/goals/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02/dossier>**,
> performance: **<https://space-coordination-chi.vercel.app/goals/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02/performance>**.
> Synthetic fixture world ("Evaluate Northstar Data Systems", used by tests and the earlier demo):
> **<https://space-coordination-chi.vercel.app/view/cd3f029c-4824-4b08-a546-de34de4fa2a4>**.
> Mutating routes require a session: a real Supabase Auth access token (JWT verified against
> Supabase Auth and mapped through `principals.auth_user_id` to an active human with membership
> roles → capabilities), or the opt-in shared demo credential for the buildathon demo. Mock mode
> simulates an owner so the full flow can be exercised locally.
> Re-seed anytime with `scripts/seed-real-vendor-live.ts` (real document case) or
> `scripts/seed-demo-live.ts` (synthetic fixture world); both are idempotent.


## The problem

When an outcome depends on several people and AI systems, the hard part is not generating the work,
it is answering: who owns each deliverable, whether a handoff was received and resolved, whether a
"complete" task has an artifact with evidence, who accepted exactly what, and why the combined
result should be trusted. Task boards, agent traces and chat threads each hold fragments; the
coordination chain between them is reconstructed by hand.

## Definitions (single source of truth: `docs/product-definitions.md`)

**Product:** SpaceCoord is a coordination and assurance system for collaborative human-agent work.
Teams distribute complex objectives across independently governed Source Spaces, coordinate through
explicit mandates, requests and dependencies, and assemble versioned, evidence-backed contributions
into verifiable outcomes — with Space View giving live visibility into execution, coordination,
dependencies and outcome health.

**First use case (demoed, not the product's domain):** project owners coordinating parallel human
and AI workstreams during complex vendor evaluations, with acceptance decisions traceable to exact
artifact versions and source-anchored evidence.

## What this is

- **Goal Space**: the shared objective boundary — statement, definition of done, acceptance criteria, accepted outcome.
- **Source Space**: a bounded workstream with a mandate, authorized human/agent contributors, local
  drafts kept separate from published artifacts, and a controlled publication path.
- **Coordination requests**: typed, attributable, stateful (viewing is not acknowledgement).
- **Artifacts + evidence**: immutable versioned contributions with page-anchored source references,
  deterministic structural verification, and human-owned acceptance.
- **Space View**: causal coordination diagnostics from durable events — traces, dependency blocks,
  not a token dashboard.

The MVP demonstrates two execution runtime adapters (`fireworks-nexus`, the Nexus `auto` router
via the documented inference API, and an `openai-compatible` adapter for any OpenAI Chat
Completions endpoint), JSON-schema-constrained findings, human contributors, deterministic
structural and integrity evidence checks, an advisory model-assisted support assessment, goal-level
performance visibility per agent and per human, and human acceptance — on a vendor-evaluation
workflow whose case document is a real, publicly published DPA.

## Repository layout

- `docs/product-spec/` — product thesis, functional spec, architecture, coordination contract.
- `docs/implementation/` — engineering handoff (16 docs), OpenAPI contract, DB migration draft,
  and the evidence-verified addendum (live API smoke tests, stack decision).
- `demo-fixtures/` — the real-document case (`real-vendor-case.json` + `pdf/pega-cloud-dpa-2024.pdf`,
  Pegasystems' published DPA, source URL and sha256 recorded) and the synthetic Northstar packet used
  by tests (`pdf/` also holds `manifest.json` with page counts and sha256).
- `app/` — Next.js 15 App Router: landing page, Goal / Space View / Events shell, `/api/v1` routes.
- `lib/` — config (mock/live mode), auth (Supabase session verification + demo credential), zod schemas, API handlers, store seam.
- `supabase/migrations/` — SQL migrations: `001_initial_schema.sql` (21 tables, RLS enabled, no client
  policies), `002_evidence_candidates.sql`, `003_account_security.sql`,
  `004_runtime_federation_and_evidence_integrity.sql` (`executions.runtime_id`,
  `documents.document_date`, `document_pages.text_sha256`, `advisory_assessments`).
- `scripts/` — `build_fixtures.py` (Markdown → PDF) and `verify_fixtures.mjs` (unpdf page checks).

## Quickstart

Judge-facing reproduction guide (fresh-clone outputs, mock and live mode, model and
configuration details, how each reported number is checked): **[`docs/REPRODUCE.md`](docs/REPRODUCE.md)**.

Requires Node 22+ (built on Node 26) and npm. Python 3.10+ with `reportlab` is needed only to
regenerate the fixture PDFs (`pypdf` optional for the build-time check; `unpdf` ships as an npm
dependency and powers `verify:fixtures`).

```bash
git clone https://github.com/etvjay/space-coordination.git
cd space-coordination
npm install
npm run dev            # http://localhost:3000
```

### Operator CLI — the full lifecycle from the terminal

`cli/` ships a zero-runtime-dependency Node CLI (`node >= 20`, pure `node:fetch`) over the same
public API the app uses — modeled on Factory's `droid exec` and Fireworks' SDK conventions:
headless auth, `--json` envelopes, idempotency keys per mutation, clean exit codes. Full
reference with examples: **[`docs/cli.md`](docs/cli.md)**.

```bash
node cli/spacecoord.mjs auth signup --email you@example.com --password '***' --env-file .env.local
node cli/spacecoord.mjs goal show <goalId> --view --json     # public read (Space View)
node cli/spacecoord.mjs demo --goal <goalId>                 # full chain: run → submit → verify → accept → dossier
node cli/spacecoord.mjs dossier export --goal <goalId> --out dossier.md
```

(`auth signup` creates the account — real Supabase Auth user plus your own workspace — and
signs you in immediately; `auth login` signs into an existing account. `auth login --demo`
exists for deployments that explicitly enable the shared demo credential via
`SPACECOORD_DEMO_SESSION_TOKEN`.)

### MCP server — let an agent host read and act on a Goal Space

`mcp/spacecoord-mcp.mjs` is a zero-dependency Model Context Protocol server (stdio) over the
same public API: three public read tools (`get_space_view`, `get_dossier`, `list_events`),
two session reads (`get_session`, `list_memberships`) and three write tools (`create_task`,
`transition_task`, `grant_membership`). Read-only by default: session tools need
`SPACECOORD_TOKEN`, write tools additionally need `SPACECOORD_MCP_WRITES=1`, and there is no
acceptance tool (acceptance stays human). Reference and client config:
**[`docs/mcp.md`](docs/mcp.md)**; pinned by `tests/mcp.test.ts` (spawns the server, speaks the
protocol, asserts the refusal paths send nothing).

### Sign-up, sign-in and the owner console

`/signup` is self-serve: it creates a real Supabase Auth account and provisions your own
workspace (one personal organization + one human principal). A brand-new account holds
exactly one capability — creating its first Goal Space — which grants the owner membership
that unlocks everything else inside that goal. `/signin` exchanges an email + password for a
real Supabase Auth access token (the same verification path the API uses server-side).
Signed-in owners get the authoring console on each
Goal Space: create Source Spaces, upload documents, create tasks and drive task transitions,
create an agent principal, issue its mandate, run the agent on a mandated task, then review the
draft version (submit → deterministic verification → human acceptance decision) and assemble
the decision dossier — each control posting the real command with `Authorization: Bearer` and a
fresh `Idempotency-Key`. Anonymous visitors keep the read-only public Space View and dossier.

**A stranger can run the whole loop from the browser (walked cold on production 2026-12-20).**
Sign up → one Goal Space → Source Space → upload a PDF (extraction completed) → create a task →
move it to `ready` → create an agent principal (`POST /api/v1/goals/{goalId}/agents`) → issue a
mandate to it → create a task carrying that mandate → **Run agent** (Fireworks Nexus `auto`
router served `deepseek-v4p1-flash-1214-ultrafast`, 201, draft version created) → **Submit
version** → **Run verification** (result `inconclusive`: 0 of 4 required criteria had mapped
evidence on a 2-page summary — reported, not hidden) → **Record decision** (`accepted`, with a
reason) → **Assemble decision dossier** (`spacecoord.dossier.v1`, v1, listing the accepted
version, the human decision and the verification runs). The same path is available headless:
`spacecoord agent create` → `spacecoord space mandate` → `spacecoord run start` → `verify` →
`accept` → `dossier export`.

Verified live 2026-12-20: `POST /api/v1/auth/signup` provisioned a real account (201), the
password grant signed in, the new owner created its first Goal Space (201) and a Source Space
inside it (201); duplicate email → 409, schema errors → 400. Tenancy is organization-scoped:
the same session reading or writing another organization's goal, task, documents or
artifacts answers 404 (`GOAL_NOT_FOUND` / `TASK_NOT_FOUND` / `ARTIFACT_VERSION_NOT_FOUND`),
and `tests/tenant-isolation.pglite.test.ts` pins all 18 command surfaces plus the
tenant-scoped reads against the real migrations.

### Roles, verification and account recovery (verified live 2026-12-20)

- **Per-Source-Space roles.** A membership carries a Goal Space and optionally a Source Space:
  `null` covers the whole goal, a `source_space_id` covers only that space. The store reads
  memberships on every command (no token caching), so a narrowed or revoked grant applies on
  the member's next request. Manage them at `/api/v1/goals/{goalId}/memberships` (GET/POST)
  and `/api/v1/memberships/{membershipId}/revoke`, or with `spacecoord member list|grant|revoke`.
  A grantee role may not exceed the caller's own capabilities (a space lead cannot mint an
  owner), the last goal-wide owner cannot be revoked, duplicates answer 409 and cross-tenant
  ids answer 404. In-organization, out-of-scope targets answer 403 `FORBIDDEN` — the caller
  already knows the object exists, it is a capability question. Live check: a `space_lead`
  scoped to Space A created a task there (201), was refused in sibling Space B (403), was
  refused granting `owner` (403, `role_escalation`), and after revocation was refused on its
  next write.
- **Email verification.** A new account can create **one** Goal Space; a second one answers
  403 `EMAIL_VERIFICATION_REQUIRED` until the email is verified. `POST /api/v1/auth/email/verify`
  consumes a single-use token (30 min TTL, sha256 at rest); the console shows a banner with a
  resend button while unverified.
- **Password reset, two paths.** `POST /api/v1/auth/password/forgot` always answers 202 (it
  never confirms whether an address exists) and mails a single-use reset link **when a mail
  provider is configured** (`RESEND_API_KEY` + `EMAIL_FROM`; the transport is a 60-line Resend
  adapter in `lib/email.ts`). Because this deployment has no mail provider, reset also works
  with **one-time recovery codes**: eight `XXXXX-XXXXX` codes are shown once at signup (or
  re-issued with `POST /api/v1/auth/recovery-codes`), stored only as sha256 digests, and each
  resets the password once via `POST /api/v1/auth/password/reset`. `POST
  /api/v1/auth/password/change` requires the current password. Live check: reset with a
  recovery code → old password refused, new password accepted, reused code → 400.
- **Where the mail dependency bites.** Without `RESEND_API_KEY`, `/forgot-password`,
  `/api/v1/auth/email/resend` and the signup response say `email_delivery_configured: false`
  rather than claiming a message went out; verification tokens exist but cannot reach the
  user, so the verification gate stays closed for accounts that cannot receive mail. Setting
  `RESEND_API_KEY` (and a verified `EMAIL_FROM` domain for arbitrary recipients) turns both
  flows on with no code change.
- **Session scope.** The browser session lives in `sessionStorage`: closing the tab or opening a
  new one signs you out and you sign in again with your password. No refresh-token rotation or
  server-side session revocation list exists yet; `POST /api/v1/auth/password/change` does not
  invalidate tokens already issued.
- **Tests.** 49 test files, 425 tests + 2 skipped (`tests/memberships.pglite.test.ts`,
  `tests/account-security.pglite.test.ts`, `tests/agent-principal.pglite.test.ts`,
  `tests/mcp.test.ts`, `tests/runtime-adapters.test.ts`, `tests/runtime-federation.pglite.test.ts`,
  `tests/advisory-and-integrity.pglite.test.ts` and `tests/cli-visibility.test.ts` added on
  2026-12-20; the suite runs the real migrations through pglite).

### Runtime adapters, evidence integrity and performance (verified live 2026-12-20)

- **Runtime adapters.** `GET /api/v1/runtimes` on production returns `default_runtime: fireworks-nexus`
  with `fireworks-nexus` configured and `openai-compatible` listed as not configured (its `note`
  names the missing environment variables). Requesting `openai-compatible` on this deployment answers
  501 `RUNTIME_NOT_CONFIGURED`; an unknown id answers 422 `RUNTIME_UNKNOWN`; a mandate whose
  `scope_json.allowed_runtimes` excludes the requested runtime answers 422 `MANDATE_SCOPE_DENIED`
  before any provider call (`tests/runtime-adapters.test.ts`,
  `tests/runtime-federation.pglite.test.ts`).
- **Integrity and freshness in verification.** Each verification run now also emits an
  `EVIDENCE_INTEGRITY` finding: `page_text` (re-hash every page of every cited document against the
  sha256 recorded at extraction), `document_bytes` (re-hash stored bytes against the sha256 recorded
  at upload; `unavailable` when storage is not configured), and `freshness` (`current` / `stale`
  over 365 days / `undated` from the optional `document_date`). A page-text or byte mismatch fails
  the run; staleness never does.
- **Advisory support assessment.** `POST /api/v1/artifact-versions/{versionId}/support-assessments`
  asks the configured runtime whether each quote supports its criterion, records the verdicts in
  `advisory_assessments`, and returns `{ assessment, note }`. It never writes `verification_runs`,
  never changes the deterministic result, and never sets acceptance. `GET` on the same path lists
  assessments newest first. The review panel has an "Assess support (advisory)" button.
- **Goal performance.** `GET /api/v1/goals/{goalId}/performance` and the Performance tab report
  per-agent and per-human rows from stored rows only (scope, executions, success rate, average
  duration, provider-reported cost, models and runtimes served, artifacts produced/accepted,
  acceptance rate, evidence anchors; human roles, commands by type, acceptance decisions). Rates are
  null with no data. Live read on the real-vendor goal: agent 1 completed / 1 failed (the failed run
  hit `finish_reason=length` at 4500 output tokens before the budget was raised), success rate 0.5,
  $0.0133, runtime `fireworks-nexus`, acceptance rate 1; human 27 commands, 1 accepted decision.
- **CLI.** `spacecoord runtimes`, `spacecoord performance --goal <id>`,
  `spacecoord assess --version <id>`, and `spacecoord run start --runtime <id>`.
- **MCP.** `get_performance`, `list_runtimes`, `list_support_assessments` (public reads; no new
  write tool, so the MCP server adds no privilege).

### MOCK mode — zero env vars, works immediately

With **no** environment variables the app starts in **MOCK MODE** and every page shows the banner
`MOCK MODE — no live backend configured`. Nothing talks to Supabase, Fireworks or QStash. The
`/api/v1` routes run against an in-memory store: every record carries `simulated: true`, Space
View metrics report `state: "no_data"` with `value_seconds: null` (no invented numbers), and the
state is lost when the dev server restarts. `GET /api/health` returns `"mode": "mock"`.

```bash
npm test                 # vitest: validators, config, API handlers, mock store, checks, runtime
npm run typecheck        # tsc --noEmit
npm run build            # next build
npm run fixtures         # regenerate demo-fixtures/pdf/*.pdf from demo-fixtures/*.md (needs reportlab)
npm run verify:fixtures  # extract the PDFs with unpdf and assert 1-based page anchors
```

### Full mode — Supabase env vars (names exact)

Full mode is selected only when **all five** required variables are present:

| Variable | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | public anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | server-only, never bundled to the browser |
| `FIREWORKS_API_KEY` | yes | server-only application runtime inference key |
| `DATABASE_URL` | yes | direct Postgres connection for the live store (`lib/config.ts` `REQUIRED_FOR_LIVE` — the pooler URL for Supabase) |
| `FIREWORKS_MODEL` | no — default `auto` | Nexus router model |
| `NEXT_PUBLIC_APP_URL` | no — default `http://localhost:3000` | |
| `FIREWORKS_BASE_URL` | no — default `https://api.fireworks.ai/inference/v1` | |
| `QSTASH_TOKEN` | no | queued worker delivery, once the queue is adopted |
| `SPACECOORD_MODE` | no | `mock` forces mock mode even with credentials present |

Copy `.env.example` to `.env.local` and fill it in. **Status of full mode:** the Supabase-backed
store, session verification and the Fireworks worker are wired. With full env present the app
leaves mock mode and `/api/health` reports `"mode": "live"`. Protected routes answer
`401 UNAUTHENTICATED` without a valid session (a verified Supabase Auth JWT mapped to an active
human principal, or the opt-in demo credential); data routes answer `503 BACKEND_NOT_CONFIGURED`
only when the store is unreachable. No request silently falls back to mock data once credentials
exist.

### Database

`supabase/migrations/001_initial_schema.sql` creates 21 tables with RLS enabled on every table
and **no** client policies: all protected reads and writes are expected to pass through
authenticated server routes that check tenant, membership, mandate and state transitions. Apply
it with the Supabase CLI (`supabase db push`) or `psql -f`. Deltas from the reference draft in
`docs/implementation/db/` are listed in the migration header.

### API surface (mirrors `docs/implementation/openapi.yaml`)

| Route | Handler |
|---|---|
| `POST /api/v1/goals` | create Goal Space (`Idempotency-Key` required) |
| `GET /api/v1/goals/{goalId}` | read Goal Space |
| `POST /api/v1/goals/{goalId}/source-spaces` | create Source Space |
| `POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/mandates` | issue a mandate to an agent principal |
| `POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks` | create a task |
| `POST /api/v1/goals/{goalId}/dependencies` | create a dependency (blocks the dependent task when required + pending) |
| `POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks/{taskId}/executions` | request an agent execution (optional `runtime_id`; default `fireworks-nexus`, model `auto`; mandate `scope_json.allowed_runtimes` may restrict) |
| `POST /api/v1/coordination-requests` | open a cross-space request |
| `POST /api/v1/coordination-requests/{requestId}/acknowledge` | acknowledge a request |
| `POST /api/v1/coordination-requests/{requestId}/respond` | respond with note/artifact (`resolve: true` closes it) |
| `POST /api/v1/coordination-requests/{requestId}/decline` | decline with reason |
| `POST /api/v1/artifact-versions/{versionId}/submit` | submit a draft version (immutable afterwards) |
| `POST /api/v1/artifact-versions/{versionId}/verification-runs` | run the deterministic evidence checks (structural + page-text/byte hash integrity + freshness) |
| `POST /api/v1/artifact-versions/{versionId}/support-assessments` | advisory model-assisted support assessment per evidence anchor (never changes verification, never sets acceptance) |
| `GET /api/v1/artifact-versions/{versionId}/support-assessments` | read advisory assessments, newest first (public read) |
| `GET /api/v1/goals/{goalId}/performance` | per-agent and per-human performance computed from stored rows (public read) |
| `GET /api/v1/runtimes` | execution runtime adapters, whether each is configured, default id (public, secret-free) |
| `POST /api/v1/artifact-versions/{versionId}/acceptance` | human accept / request revision / reject |
| `POST /api/v1/tasks/{taskId}/transition` | task state machine (doc 02 §6 edges; guards `TASK_TRANSITION_INVALID` / `TASK_STILL_BLOCKED` / `TASK_NOT_COMPLETABLE`) |
| `POST /api/v1/goals/{goalId}/dossier` | assemble the decision dossier export from accepted versions only |
| `GET /api/v1/goals/{goalId}/dossier` | read the assembled dossier (public read) |
| `POST /api/v1/goals/{goalId}/documents`, `POST /api/v1/documents/{documentId}/extract` | ingest + extract page text |
| `GET /api/v1/goals/{goalId}/events?after=&limit=` | durable event catch-up |
| `GET /api/v1/goals/{goalId}/space-view` | Space View projection (public read: topology, requests, tasks, dependencies, three measured metrics, agent-activity feed with per-execution served model / cost / latency / verification) |
| `POST /api/v1/goals/{goalId}/demo-run` | **public demo action** (no session): runs one real Nexus Auto execution on the staged demo task, submits the draft and records deterministic verification — never auto-accepts; budget-capped (`SPACECOORD_DEMO_RUN_DAILY_LIMIT`, default 20/24h) with `429 DEMO_RUN_BUDGET_EXCEEDED` past the cap; attributed to the seeded demo owner |
| `GET /api/health` | process/build status and current mode (no secrets) |

Mutating commands require `Idempotency-Key` (8–128 visible ASCII characters); the same key with
the same body replays the stored response (`idempotent-replayed: true`), a different body
answers `409 IDEMPOTENCY_KEY_REUSED`. Request bodies are strict: unknown fields are rejected with
`422 VALIDATION_FAILED`. Malformed JSON is `400`, schema/domain validation is `422`.

### Live demo

- Deployment: <https://space-coordination-chi.vercel.app> (Supabase Postgres + Storage, live mode).
- Guest Space View (no account), real-document case:
  <https://space-coordination-chi.vercel.app/view/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02>; synthetic
  fixture world: <https://space-coordination-chi.vercel.app/view/cd3f029c-4824-4b08-a546-de34de4fa2a4>.
- **Real-document chain, run live on production (2026-12-20)**: goal `acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02`
  holds one document, `pega-cloud-dpa-2024.pdf` (Pegasystems Data Processing Addendum, Revised
  August 2024, 23 pages, sha256 `e9acc7ac…3955`, document date 2024-08-01). One demo-run execution
  (`df3d7530-2138-4eed-b604-70c8a826434b`) on `fireworks-nexus` (served
  `deepseek-v4p1-flash-1214-ultrafast`, requested model `auto`) cost $0.0133 and produced artifact
  version `51418984-70fc-4005-8ddb-21ee4440bf52` with 8 evidence anchors. Verification run
  `b23512ec-c451-47e9-ae67-69d3573ce6be` returned `passed` with 23/23 page text hashes verified,
  the document bytes hash verified, and the document flagged **stale** (871 days old, threshold
  365). Advisory support assessment `fccba026-f9be-4f09-873a-9e2af06bcab0` returned `mixed` across
  8 anchors. The demo owner recorded an `accepted` decision (with the stale warning and the mixed
  advisory named in the reason) and assembled a dossier that lists the stale-document warning in
  `evidence_warnings`.
- Seeded world (fictional, labelled): 4 Source Spaces, 3 coordination requests (one open, one
  acknowledged, one resolved), 5 packet PDFs → 11 extracted pages, 4 tasks (one blocked by an
  open request), 1 agent mandate, 28 events before the chain.
- The drive script `scripts/drive-live-chain.ts` runs the real chain against production with
  the shared demo credential: agent execution through Nexus Auto → submit → deterministic
  verification → human acceptance → decision dossier assembly. Recorded results: v1 (served
  `glm-5p3`) missed the incident notice criterion → verification `failed` → `revision_requested`;
  v2 (served `deepseek-v4p1-flash-1214-ultrafast`) passed 3/3 → `accepted`; v3 (served `glm-5p3`,
  $0.0043) passed 3/3 → `accepted` → dossier assembled with 3/3 required criteria supported.
  Same-key retries replay the recorded commands (no second provider spend).
- Decision dossier (public read, no login):
  <https://space-coordination-chi.vercel.app/goals/cd3f029c-4824-4b08-a546-de34de4fa2a4/dossier>.
  Composed ONLY from accepted artifact versions plus explicit unresolved items (open requests,
  blocked tasks, uncovered criteria, pending decisions). Verification is structural; the final
  decision is human-owned.
- Sessions in live mode: a **real Supabase Auth access token** (JWT `Authorization: Bearer`) is
  verified against Supabase Auth and mapped through `principals.auth_user_id` to an active human
  principal; capabilities come from the principal's active membership roles (`owner` → all).
  Verified live: a password-grant session performed a task transition (201); a forged token and
  an anonymous request were both denied 401. Accounts are self-serve: `/signup` and
  `spacecoord auth signup` create the Supabase Auth user through the public API (the
  service-role key stays server-side) and provision the workspace; a fresh account gets the
  single bootstrap capability `goal.create`, and creating its first Goal Space grants the
  owner membership. Alternatively, for the buildathon demo, set
  `SPACECOORD_DEMO_SESSION_TOKEN` (unset by default): one **shared** demo credential mapping to
  the seeded demo owner, constant-time compare, never logged. Agent principals never
  authenticate through this path (doc 03 §2: workers use scoped execution credentials).
- The public guest Space View renders a live **agent-activity feed**: one card per execution
  with the model that served the call (requested model is always `auto` — Nexus Auto routes
  per call; three distinct open models have served the live goal so far), provider-reported
  cost and latency, evidence-anchor count and the deterministic verification result. The
  **Run the agent now** button in that panel is a public, budget-capped demo action: each
  click performs a real Nexus Auto execution (≈$0.001–0.007), auto-submits the draft version
  and records verification — acceptance stays human-only. Verified live 2026-12-19: three
  interactive demo runs (two via the API, one via the public button in the browser), all
  deterministically verified, none auto-accepted.
- Migration `002_evidence_candidates.sql` drops the (document_id, page_number) FK so candidate
  evidence with an out-of-range page is stored unvalidated and recorded as a failing
  verification finding (doc 17 §9). Applied to the live database.

## Honest limits

- Authorization has two layers. Tenant isolation: every command and authenticated read
  resolves its target inside the caller's organization and answers 404 otherwise, backed by
  composite `(goal_id, organization_id)` foreign keys; Supabase RLS is enabled with no client
  policies, so all access goes through the server. Within an organization: per-Source-Space
  membership roles, read from the database on every command. Memberships are a **human**
  boundary — agent principals are authorized by their mandates and the execution rules, not by
  memberships. Public guest projections (Space View, events catch-up, `/view/[goalId]`, the
  dossier page) stay public by design.
- **A principal belongs to one organization.** `principals.organization_id` is a single value
  and the session is scoped to it, so membership management works between principals of the
  same organization (grant/revoke by email); cross-organization invitations are not
  implemented. A self-serve signup always creates its own new organization.
- **No mail provider is configured on this deployment.** Emailed reset links and verification
  emails are implemented and tested but only send when `RESEND_API_KEY` (and, for arbitrary
  recipients, a verified `EMAIL_FROM` domain) is set. Password reset works today through
  one-time recovery codes; **email verification cannot complete without mail delivery**, so a
  self-serve account on this deployment can hold one Goal Space until a provider is added.
  Signup still pre-confirms the Supabase Auth email (`email_confirm: true`) so the password
  grant works immediately; verification is our own gate, not Supabase's.
- Recovery codes, auth tokens and password changes are rate-limited by an in-memory per-IP,
  per-endpoint throttle (10 per 15 minutes) — best-effort, per serverless instance, not a
  distributed limiter.
- No two-factor authentication, no session revocation list (a signed Supabase JWT stays valid
  until it expires), no SSO/SAML.
- **Execution runtimes.** Two adapters ship in `lib/runtime`: `fireworks-nexus` (default; the Nexus
  `auto` router) and `openai-compatible` (any OpenAI Chat Completions endpoint, configured with
  `SPACECOORD_RUNTIME_OPENAI_BASE_URL`, `SPACECOORD_RUNTIME_OPENAI_API_KEY`, optional
  `SPACECOORD_RUNTIME_OPENAI_MODEL`). Executions record `runtime_id`; a mandate may pin
  `scope_json.allowed_runtimes` (an execution outside it answers 422 `MANDATE_SCOPE_DENIED` before
  any provider call); `GET /api/v1/runtimes` lists the adapters and which are configured. **On this
  deployment only `fireworks-nexus` is configured** (the production env holds no second provider
  credential), so `openai-compatible` answers 501 `RUNTIME_NOT_CONFIGURED` naming the missing
  variables — there is no silent fallback. Multi-runtime federation of a single task, cross-runtime
  routing policies and A2A are not implemented.
- **Evidence checks are structural and integrity-bound, not truth.** A valid anchor proves the
  quote occurs verbatim on the cited page, the page exists, the document is authorized, and the
  stored page text and document bytes still match the sha256 recorded at extraction and upload
  (`document_pages.text_sha256`, `documents.content_sha256`; a mismatch fails the run). Freshness
  is reported separately from an optional `document_date` (stale over 365 days, undated when
  absent) and never fails a run. None of that proves a statement is true, current in operation,
  authentic beyond the recorded hash, or legally sufficient. A model-assisted **advisory support
  assessment** (`POST /api/v1/artifact-versions/{versionId}/support-assessments`) records, per
  anchor, whether the quote appears to support its criterion (`supports | partial | contradicts |
  unclear`) in `advisory_assessments`; it never changes the deterministic result and never sets
  acceptance. Pages extracted before migration 004 keep `text_sha256 = null` and are reported as
  `PAGE_TEXT_HASH_NOT_RECORDED` until re-extracted; document-byte verification requires storage.
- **The vendor case is a real public document.** The live demo goal evaluates Pegasystems Inc.'s
  published Data Processing Addendum (Revised August 2024, 23 pages); `demo-fixtures/real-vendor-case.json`
  records the source URL, retrieval time, byte size and sha256, and `scripts/seed-real-vendor-live.ts`
  seeds it. The rubric, Goal Space and review tasks are ours; the document and every quote are the
  vendor's own words. The Northstar Data Systems packet remains a synthetic fixture used by tests.
  The DPA is dated 2024-08-01, so verification reports it stale and the dossier says so.
- **Performance figures are records, not scores.** `GET /api/v1/goals/{goalId}/performance` (and the
  Performance tab) reports per-agent and per-human activity from stored rows: rates are null when
  nothing finished yet (never 0), cost is the provider-reported `cost_usd`, and an acceptance rate
  is a count of human decisions, not a quality measure. In mock mode it returns zero activity with
  `simulated: true`.
- Not market-validated. The thesis is a hypothesis until target-user discovery says otherwise.

## After the buildathon

The next four weeks are committed in public in `docs/submission/post-buildathon-plan.md`:
mail provider + cross-organization invitations, an npm SDK and an MCP server, an independent
review of the authorization boundary, then a paid pricing pilot. A pricing hypothesis (free
self-host; hosted Team tier; usage-based Scale) is in the submission draft, labelled as
proposed and not validated.

## Build-time AI use

Built with Hermes Agent routed through Fireworks Nexus Auto (`nexus hermes`). App runtime inference
is a separate integration (server-side API key). Disclosed per buildathon rules.

## License

MIT (`LICENSE`).
