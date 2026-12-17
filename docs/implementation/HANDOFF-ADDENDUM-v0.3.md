# Handoff Addendum — v0.3 corrections and resolutions

Evidence-verified 17 Dec 2026. Patches `space-coordination-implementation-handoff-v0.3`.
Applies to the build as authoritative unless contradicted by live testing during the build.

## 1. RESOLVED blockers (from doc 13 §2)

| ID | Resolution | Evidence |
|---|---|---|
| B-006 | Participant registered + approved (owner, 17 Dec) | Owner confirmation |
| B-008/B-009 | **App runtime model = `auto` (Nexus router).** Named open models are FORBIDDEN on this account: `accounts/fireworks/models/glm-5p3-flash` → HTTP 403 "Your Nexus plan includes the Nexus router (firerouter, nexus or auto) and Claude, GPT and Gemini models." `FIREWORKS_MODEL` env stays configurable; default value `auto`. Full path `accounts/fireworks/routers/auto` also verified. | Live API call 17 Dec, request_id chatcmpl-0b310401b3a145ee837d94b86cd95040 |
| B-007 | **Open-weight only, enforced.** `nexus auto --providers fireworks` pinned 17 Dec (no local closed keys; account Provider Keys: Anthropic not connected, OpenAI not connected — verified via `nexus auto`). Router can only serve Fireworks-hosted open models regardless of plan entitlement. Owner: confirm the registration form says open-weight-only; report the same at submission. Reset with `nexus auto --reset` would re-open closed routing — do not. | `nexus auto` live readout 17 Dec; served models all Fireworks-hosted |
| — | Structured outputs **verified through the router**: `response_format: {type:"json_schema"}` on `auto` → HTTP 200, schema-valid evidence object (exact quote, 1-based page anchor, correct status enum), served by `deepseek-v4p1-flash-1214-ultrafast`, $0.0004/turn. Note: router may return `reasoning_content`; reference code reads `message.content`, which is correct. | Live call 17 Dec, chatcmpl-9e20ab76; smoke-test artifact `docs/implementation/release-evidence.md` seed |

## 2. Corrections to handoff docs

- **Doc 04 §1 (application runtime model):** `glm-5p3-flash` candidate default is invalid on this account. Use `auto`. Doc's §9 smoke test items 3–4 are DONE (see above); remaining items run against the deployed app.
- **Doc 05 / spec P-002 (SSE for Space View):** Vercel Hobby caps total function duration at **300 s including streaming time**; holding an SSE channel open for the whole job is fragile. **Use client polling (1–2 s) of the job/event rows, or Supabase Realtime Postgres Changes (WebSocket, free: 200 concurrent, 100 msg/s).** Keep the durable event cursor for reconnect catch-up either way. (Vercel docs: vercel.com/docs/functions/limitations, …/configuring-functions/duration)
- **Doc 11 §3 (env list):** add `QSTASH_TOKEN` (if QStash adopted) and `FIREWORKS_MODEL=auto`. Supabase envs as listed.
- **Doc 11 auth note (demo pitfall found by research):** Supabase built-in auth emails are rate-limited to **2/hour/project** on free. Pre-create demo accounts with **password auth**; do not rely on magic links during the demo or repeated tests.

## 3. Stack decision (Exa-researched, cited; resolves B-001..B-005, O-001/O-002/O-006)

**Recommended: Vercel Hobby (Next.js app) + Supabase Free (Postgres + Auth + private Storage + Realtime) + Upstash QStash free (durable job delivery) + client polling.**

- Job pattern: insert `queued` execution row w/ idempotency key → publish signed QStash message → route atomically claims row (status `running`), calls Fireworks (`auto`, ≤60 s), writes result/error + status. QStash free: 1,000 msgs/day, 15-min response ceiling, retries ⇒ handler must be idempotent (at-least-once delivery). 60 s call fits Vercel's 300 s cap.
- **Accepted simplification (if QStash costs >2 h to integrate):** run the execution inline in the API route with the same status rows and polling. Loses durable retry; acceptable for the demo, must be disclosed in honest limits.
- Supabase free limits to respect: 500 MB DB, 1 GB storage, 50 MB/file, private buckets by default (RLS/signed URLs), Realtime 2 M msgs/month. Demo fixtures are small text PDFs ⇒ fine.
- Alternatives considered (Exa, cited): Neon free (1 GB DB, integrated Better Auth/Storage now exist but beta-sensitive; scale-to-zero after 5 min), Railway free (services sleep 5–10 min idle ⇒ demo risk; $5 Hobby fixes it; we hold a Railway MCP connector if preferred), Render (no free background workers), Fly.io (card/billing friction).
- **PDF extraction: `unpdf`** — `extractText` returns one string per page, 1-based page selection, PDF.js underneath, permissive, TS-friendly. Fallback: pdf-parse v2/v3 (`{text,num}` per page). Avoid deprecated mupdf-js (AGPL). Test with the actual fixture PDFs; no library guarantees printed page labels or visual reading order — carry physical page index as the anchor (spec already says 1-based page records).

## 4. Remaining open items

1. gh auth completion (device code issued 17 Dec) → then repo bootstrap.
2. Owner: registered model option (open-only vs open+closed) and track (Indie vs Startup) — needed for wedge sheet weighting (Indie: user value 40%; Startup: business 30% + market readiness 25%).
3. Demo voice recording slot with owner, Sun Dec 20 (HackerSquad in-browser camera+mic recorder; rehearse first).
4. Nexus Analytics + Savings dashboard screenshots at submission time (both required by kickoff slides).
