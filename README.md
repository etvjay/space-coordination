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
> Seeded demo world (fictional "Evaluate Northstar Data Systems"):
> **<https://space-coordination-chi.vercel.app/view/cd3f029c-4824-4b08-a546-de34de4fa2a4>** —
> public guest Space View, read-only, no login.
> Mutating routes answer 401 until real session auth lands (the auth stub denies by default in
> live mode; mock mode simulates an owner so the full flow can be exercised locally).
> Re-seed anytime with `scripts/seed-demo-live.ts` (idempotent).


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

The MVP demonstrates one Fireworks-backed agent executor (Nexus Auto router via the documented
inference API, JSON-schema-constrained findings), human contributors, deterministic evidence checks
and human acceptance, on a fictional vendor-evaluation workflow.

## Repository layout

- `docs/product-spec/` — product thesis, functional spec, architecture, coordination contract.
- `docs/implementation/` — engineering handoff (16 docs), OpenAPI contract, DB migration draft,
  and the evidence-verified addendum (live API smoke tests, stack decision).
- `demo-fixtures/` — fictional vendor documents for the demonstration. All vendor content is fictional.
  `demo-fixtures/pdf/` holds the generated PDFs plus `manifest.json` (page counts, sha256).
- `app/` — Next.js 15 App Router: landing page, Goal / Space View / Events shell, `/api/v1` routes.
- `lib/` — config (mock/live mode), auth stub, zod schemas, API handlers, store seam.
- `supabase/migrations/` — SQL migrations (`001_initial_schema.sql`, RLS enabled, no client policies).
- `scripts/` — `build_fixtures.py` (Markdown → PDF) and `verify_fixtures.mjs` (unpdf page checks).

## Quickstart

Requires Node 22+ (built on Node 26) and npm. Python 3.10+ with `reportlab` is needed only to
regenerate the fixture PDFs (`pypdf` optional for the build-time check; `unpdf` ships as an npm
dependency and powers `verify:fixtures`).

```bash
git clone https://github.com/etvjay/space-coordination.git
cd space-coordination
npm install
npm run dev            # http://localhost:3000
```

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

Full mode is selected only when **all four** required variables are present:

| Variable | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | public anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | server-only, never bundled to the browser |
| `FIREWORKS_API_KEY` | yes | server-only application runtime inference key |
| `FIREWORKS_MODEL` | no — default `auto` | Nexus router model |
| `NEXT_PUBLIC_APP_URL` | no — default `http://localhost:3000` | |
| `FIREWORKS_BASE_URL` | no — default `https://api.fireworks.ai/inference/v1` | |
| `QSTASH_TOKEN` | no | queued worker delivery, once the queue is adopted |
| `SPACECOORD_MODE` | no | `mock` forces mock mode even with credentials present |

Copy `.env.example` to `.env.local` and fill it in. **Honest status of full mode in this
scaffold:** the Supabase-backed store, session verification and the Fireworks worker are not
wired yet. With full env present the app leaves mock mode, `/api/health` reports `"mode": "live"`,
the banner changes to `LIVE ENV DETECTED — Supabase-backed store not wired in this scaffold`,
protected routes answer `401 UNAUTHENTICATED` (auth stub in `lib/auth.ts`) and data routes answer
`503 BACKEND_NOT_CONFIGURED` (`lib/store/live-store.ts`). No request silently falls back to mock
data once credentials exist.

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
| `POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks/{taskId}/executions` | request an agent execution (Fireworks Nexus Auto, model `auto`) |
| `POST /api/v1/coordination-requests` | open a cross-space request |
| `POST /api/v1/coordination-requests/{requestId}/acknowledge` | acknowledge a request |
| `POST /api/v1/coordination-requests/{requestId}/respond` | respond with note/artifact (`resolve: true` closes it) |
| `POST /api/v1/coordination-requests/{requestId}/decline` | decline with reason |
| `POST /api/v1/artifact-versions/{versionId}/submit` | submit a draft version (immutable afterwards) |
| `POST /api/v1/artifact-versions/{versionId}/verification-runs` | run the deterministic evidence checks |
| `POST /api/v1/artifact-versions/{versionId}/acceptance` | human accept / request revision / reject |
| `POST /api/v1/goals/{goalId}/documents`, `POST /api/v1/documents/{documentId}/extract` | ingest + extract page text |
| `GET /api/v1/goals/{goalId}/events?after=&limit=` | durable event catch-up |
| `GET /api/v1/goals/{goalId}/space-view` | Space View projection (public read: topology, requests, tasks, dependencies, three measured metrics) |
| `GET /api/health` | process/build status and current mode (no secrets) |

Mutating commands require `Idempotency-Key` (8–128 visible ASCII characters); the same key with
the same body replays the stored response (`idempotent-replayed: true`), a different body
answers `409 IDEMPOTENCY_KEY_REUSED`. Request bodies are strict: unknown fields are rejected with
`422 VALIDATION_FAILED`. Malformed JSON is `400`, schema/domain validation is `422`.

### Live demo

- Deployment: <https://space-coordination-chi.vercel.app> (Supabase Postgres + Storage, live mode).
- Guest Space View (no account): <https://space-coordination-chi.vercel.app/view/cd3f029c-4824-4b08-a546-de34de4fa2a4>.
- Seeded world (fictional, labelled): 4 Source Spaces, 3 coordination requests (one open, one
  acknowledged, one resolved), 5 packet PDFs → 11 extracted pages, 4 tasks (one blocked by an
  open request), 1 agent mandate, 28 events before the chain.
- The drive script `scripts/drive-live-chain.ts` runs the real chain against production with
  the shared demo credential: agent execution through Nexus Auto → submit → deterministic
  verification → human acceptance. Recorded result: v1 (served `glm-5p3`) missed the incident
  notice criterion → verification `failed` → `revision_requested`; v2 (served
  `deepseek-v4p1-flash-1214-ultrafast`) passed 3/3 → `accepted`.
- Write access in live mode is opt-in: set `SPACECOORD_DEMO_SESSION_TOKEN` (unset by default)
  and send `Authorization: Bearer <token>`. It maps to the seeded demo owner — one shared
  credential for the buildathon demo, **no per-user authentication** in this scaffold. Compare
  is constant-time; the value is never logged. Real Supabase Auth session verification is not
  wired yet, so every write stays 401 without the demo credential.
- Migration `002_evidence_candidates.sql` drops the (document_id, page_number) FK so candidate
  evidence with an out-of-range page is stored unvalidated and recorded as a failing
  verification finding (doc 17 §9). Applied to the live database.

## Honest limits (pre-build)

- One execution runtime adapter (Fireworks). No cross-runtime federation, no A2A in MVP.
- Evidence checks are structural (quote occurs on the cited page) — they do not certify truth,
  authenticity or legal compliance. The final vendor decision is human-owned.
- Not market-validated. The thesis is a hypothesis until target-user discovery says otherwise.

## Build-time AI use

Built with Hermes Agent routed through Fireworks Nexus Auto (`nexus hermes`). App runtime inference
is a separate integration (server-side API key). Disclosed per buildathon rules.

## License

TBD before submission (MIT intended).
