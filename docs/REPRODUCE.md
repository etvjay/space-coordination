# Reproduce this build

For a judge (or any builder) who wants to set the project up, inspect it and reproduce the
reported numbers without trusting the submission text. Everything below was run on
2026-12-20 from a fresh clone on Node 26.15.1 / npm 11 and the outputs are quoted as returned.

## 1. Fresh clone, zero configuration (mock mode)

```bash
git clone https://github.com/etvjay/space-coordination.git
cd space-coordination
npm install          # ~8s, no native build steps
npm run dev          # http://localhost:3000
```

Observed from the fresh clone on 2026-12-20:

| Step | Command | Result |
|---|---|---|
| Landing page | `curl -s -o /dev/null -w '%{http_code}' localhost:3000/` | `200` |
| Health | `curl -s localhost:3000/api/health` | `{"status":"ok","mode":"mock","mock_mode":true,"banner":"MOCK MODE — no live backend configured","live_backend_ready":false,"store":"mock"}` |
| Signup page | `curl -s -o /dev/null -w '%{http_code}' localhost:3000/signup` | `200` |
| Create a goal | `curl -s -X POST localhost:3000/api/v1/goals -H 'content-type: application/json' -H "idempotency-key: $(uuidgen)" -d '{"title":"Repro check","objective":"…","definition_of_done":[{"id":"c1","title":"Criterion one","mandatory":true}]}'` | `201`, body `data.id = <uuid>`, `simulated: true` |
| Space View (public) | `curl -s localhost:3000/api/v1/goals/<id>/space-view` | `200` |
| Guest page | `curl -s -o /dev/null -w '%{http_code}' localhost:3000/view/<id>` | `200` |
| Agent demo run | `curl -s -X POST localhost:3000/api/v1/goals/<id>/demo-run -H "idempotency-key: $(uuidgen)" -H 'content-type: application/json' -d '{}'` | `409 MOCK_UNSUPPORTED` — the demo run needs live Fireworks; mock mode says so instead of faking a model call |

With no environment variables every record is `simulated: true`, Space View metrics report
`state: "no_data"` with `value_seconds: null`, and `POST /demo-run` refuses. That is the
honest-mock rule: nothing invents a number or a model response.

The CLI works against that local server too (it is the same public API):

```bash
node cli/spacecoord.mjs health --url http://127.0.0.1:3000
node cli/spacecoord.mjs goal show <id> --view --url http://127.0.0.1:3000
```

## 2. Tests, typecheck, build

```bash
env -u DATABASE_URL -u FIREWORKS_API_KEY -u SUPABASE_SERVICE_ROLE_KEY npx vitest run
npx tsc --noEmit
npm run build
```

- Suite: **49 files, 425 passed | 2 skipped**, ~31 s, run as `npm test` inside the fresh clone
  on 2026-12-20 (no env vars set). The `pglite` projects run the real
  SQL migrations (`supabase/migrations/*.sql`) through PGlite in-process, so schema
  invariants, triggers, tenant isolation, per-Source-Space authorization and account security
  are tested against the actual DDL, not a hand-written fake.
- The two skipped tests are the opt-in live smoke (`SPACECOORD_LIVE_SMOKE=1`).
- `npm run verify:fixtures` extracts the demo PDFs with `unpdf` and asserts the 1-based page
  anchors the evidence checker cites.

## 3. Live mode (the deployment the submission links to)

Selected only when all five variables are present: `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `FIREWORKS_API_KEY`,
`DATABASE_URL` (see `lib/config.ts` `REQUIRED_FOR_LIVE`). Optional: `FIREWORKS_MODEL`
(default `auto`), `NEXT_PUBLIC_APP_URL`, `SUPABASE_STORAGE_BUCKET`, `RESEND_API_KEY`,
`EMAIL_FROM`. Runtime adapters: `SPACECOORD_RUNTIME` (default `fireworks-nexus`),
`SPACECOORD_RUNTIME_OPENAI_BASE_URL`, `SPACECOORD_RUNTIME_OPENAI_API_KEY`,
`SPACECOORD_RUNTIME_OPENAI_MODEL` (the `openai-compatible` adapter; unset on production, so it
answers 501 `RUNTIME_NOT_CONFIGURED`).

Model and configuration details a judge would ask about:

- **Runtime inference** goes to Fireworks Nexus Auto: `FIREWORKS_MODEL=auto`, base URL
  `https://api.fireworks.ai/inference/v1` (the Nexus router). Named open models are refused
  on this account (HTTP 403 from the router), so `auto` is the only model id the app sends;
  the response's `model` field is what gets recorded per execution row. Structured output is
  requested with `response_format: {type:"json_schema"}` and read from `message.content`.
- **Migrations**: `supabase/migrations/000_schema.sql`, `001_…`, `002_…`,
  `003_account_security.sql`, `004_runtime_federation_and_evidence_integrity.sql` (applied to
  production on 2026-12-20: `executions.runtime_id`, `documents.document_date`,
  `document_pages.text_sha256`, `advisory_assessments`). Apply with
  `node scripts/apply-migration.mjs <file>` (uses `DATABASE_URL`) or `supabase db push`.
- **Real-document case**: `npx vite-node scripts/seed-real-vendor-live.ts` seeds the goal
  "Evaluate Pegasystems Inc. — public DPA" from `demo-fixtures/pdf/pega-cloud-dpa-2024.pdf`
  (Pegasystems Data Processing Addendum, Revised August 2024, 23 pages; the script refuses to
  seed if the file's sha256 differs from `demo-fixtures/real-vendor-case.json`).
- **Synthetic fixture world**: `npx vite-node scripts/seed-demo-live.ts` seeds the fictional
  "Evaluate Northstar Data Systems" goal (idempotent: fixed ids, deterministic keys,
  content-hash dedupe). `npx vite-node scripts/drive-live-chain.ts` drives the real chain through the
  public API (execution → submit → verify → human accept).
- **Production**: https://space-coordination-chi.vercel.app (Vercel, Next.js 15 App Router).
  `/api/health` returns `mode: live, store: live, simulated: false`.

## 4. Reproducing the reported numbers

Every number in the submission traces to a row or a response:

| Claim | Where it comes from | How to check |
|---|---|---|
| $0.0039–$0.0065 per agent execution | `agent_executions` rows (provider-reported cost) surfaced in the Space View `agent_activity` feed | `GET /api/v1/goals/cd3f029c-4824-4b08-a546-de34de4fa2a4/space-view` → `agent_activity[].cost_usd` |
| 2.2–6.4 s model latency | same rows (`latency_ms`) | same response |
| Evidence completeness 3/3 | Space View `metrics.evidence_completeness` | same response |
| Acknowledgement latency (n=2) and blocked duration | Space View `metrics` (`state`, `value_seconds`, `sample_size`) | same response; `no_data` until a sample exists |
| Verification v1 failed (1 uncovered criterion, 1 paraphrased quote), v2/v3 passed 3/3 | `verification_runs` rows + the public feed | Space View `agent_activity[].verification` |
| 49 test files / 425 tests (+2 skipped) | `npx vitest run` summary | run it |
| Real-document chain: execution `df3d7530…` $0.0133, version `51418984…` accepted, verification `b23512ec…` passed with 23/23 page hashes + bytes verified and the DPA flagged stale (871 days), advisory `fccba026…` mixed across 8 anchors, dossier lists the stale warning | rows in `executions`, `verification_runs`, `advisory_assessments`, `acceptance_decisions`, the dossier content | `GET /api/v1/goals/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02/space-view` (`agent_activity[].runtime_id`, `verification`), `/api/v1/goals/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02/performance`, `/api/v1/goals/acfcb6ef-bcf9-48e8-bd1e-2099a7b3cd02/dossier` (`evidence_warnings`) |
| 36/36 live account-security and per-Space role checks | `docs/implementation/P0-STATUS-2026-12-18.md` close-out 2 (each check listed) | re-run the same endpoints with a throwaway signup: the routes, bodies and expected codes are in `docs/implementation/03-api-and-command-contract.md` §10 |
| Self-serve loop on a fresh account (signup → agent → mandate → run → submit → verify → accept → dossier) | `docs/implementation/03-api-and-command-contract.md` §11 (ids and status codes recorded) | sign up at `/signup`, then follow the console top to bottom, or headless: `spacecoord agent create` → `space mandate` → `run start` → `verify` → `accept` → `dossier export`; `GET /api/v1/goals/<id>/dossier` returns the assembled dossier |

The measurement definitions (denominators, windows) are in `docs/implementation/05-…` and the
Space View `note` field; the numbers are computed from Postgres rows, not hand-entered.

## 5. Reported outputs on disk

- `docs/implementation/P0-STATUS-2026-12-18.md` — the three close-outs (2026-12-18, 2026-12-20
  account security, 2026-12-20 MCP) with commit ids and live results.
- `docs/implementation/P0-STATUS-2026-12-20.md` — pass 4: the three honest limits closed
  (runtime registry, integrity/freshness/advisory, real Pegasystems DPA case), goal performance
  view, the live chain with ids, and the test-isolation fix.
- `docs/implementation/scorecard-submission-2026-12-20.json` — the self-scored card
  (13 axes scored 0-3), 31/39 = 79.5%, gate FIX-FIRST until the video exists and the form is
  filed.
- `docs/submission/submission-draft.md` — the portal fields and the pricing hypothesis.
- `docs/mcp.md` — the MCP server (11 tools, read-only by default; added `get_performance`,
  `list_runtimes`, `list_support_assessments`).
- `docs/cli.md` — the operator CLI reference.
- `docs/implementation/openapi.yaml` — 36 paths, including auth recovery, memberships,
  `/runtimes`, `/goals/{goalId}/performance` and `…/support-assessments`.

## 6. Known limits (not hidden)

- No mail provider is configured on the deployment: emailed reset and verification links are
  implemented and tested but only send with `RESEND_API_KEY`; password reset works today
  through one-time recovery codes, and an unverified account can hold one Goal Space.
- Two runtime adapters ship, but production configures only `fireworks-nexus`: the
  `openai-compatible` adapter answers 501 `RUNTIME_NOT_CONFIGURED` there until a second provider
  credential is set. No federation of one task across runtimes, no A2A.
- Verification is structural and integrity-bound (quote on page, page text and bytes match their
  recorded hashes, freshness reported from the optional document date). It does not prove truth,
  operational currency or legal sufficiency; the advisory support assessment is model judgement
  recorded separately and never changes verification or acceptance.
- The real-document case's DPA is dated 2024-08-01, so it is reported stale (871 days at
  2026-12-20) and the dossier lists that warning rather than hiding it.
- A principal belongs to one organization; cross-organization invitations are not built.
- The rate limiter for recovery endpoints is in-memory per serverless instance.
- No 2FA, no session revocation list, no SSO.
- The MCP server runs from the repo, not from npm.
