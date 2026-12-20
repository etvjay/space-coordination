# Post-buildathon shipping plan

Written 2026-12-20, the day before the buildathon submission deadline. It exists so the next
four weeks are committed in public rather than promised in a video. Each week has one
shippable outcome, a measurable bar, and the gap it closes. Nothing here is claimed as done.

State at the start of the plan (all verified live 2026-12-20, 36/36 checks):

- Live: https://space-coordination-chi.vercel.app (live mode, public guest Space View).
- 49 test files, 425 tests, CI green on every push.
- Two runtime adapters (`fireworks-nexus` default, `openai-compatible`); only
  `fireworks-nexus` is configured on production today.
- Self-serve signup, tenant isolation (404 across organizations), per-Source-Space roles with
  no escalation, password reset via one-time recovery codes, email-verification gate.

## Week 1 (Dec 21-27) — make onboarding complete for a stranger

| Item | Outcome | Bar |
|---|---|---|
| Mail delivery | `RESEND_API_KEY` + a verified `EMAIL_FROM` domain on production; emailed reset links and verification emails send | A stranger signs up, receives the verification email, verifies, and creates a second Goal Space without operator help |
| Cross-organization invitations | Invite a person who already has an account into an existing Goal Space (an invitation row with its own token, accepted from the console or CLI) | Two accounts from two signups share one Goal Space with different roles; the invited account's session resolves the target organization from the invitation, not from `principals.organization_id` |
| First design-partner session | One named design partner runs a real vendor evaluation end to end, cold | Written notes: what they did first, where they stalled, what they asked for that does not exist |
| Second runtime adapter live | Set `SPACECOORD_RUNTIME_OPENAI_BASE_URL` / `_API_KEY` to a second provider on production and run one execution on `openai-compatible` | `GET /api/v1/runtimes` shows it configured; the execution row records `runtime_id: openai-compatible` and the performance view lists it under `runtimes_served`; a mandate with `scope_json.allowed_runtimes: ["fireworks-nexus"]` refuses it with 422 before any provider call |

Gap closed: "email verification needs a mail provider", "a principal belongs to one
organization", "no signed design partner".

## Week 2 (Dec 28-Jan 3) — the channels developers and agents actually use

| Item | Outcome | Bar |
|---|---|---|
| npm-published SDK | `@spacecoord/sdk` on npm — typed client for the public API (auth, goals, spaces, tasks, documents, executions, verification, acceptance, memberships) | A fresh Node project installs it and drives a full chain against production in under 30 lines |
| MCP server on npm | The stdio server shipped 2026-12-20 (`mcp/spacecoord-mcp.mjs`, 11 tools, writes gated) published as `spacecoord-mcp` with an npx one-liner | `npx spacecoord-mcp` answers `initialize` + `tools/list` from a clean machine; a write tool is refused without `SPACECOORD_TOKEN` and `SPACECOORD_MCP_WRITES=1` |
| Public OpenAPI drift check | CI step that compares `docs/implementation/openapi.yaml` paths against the Next.js route table | A new route without an OpenAPI entry fails CI |

Gap closed: "no npm-published SDK" (the MCP server is in the repo and verified; publishing it is the remaining step).

## Week 3 (Jan 4-10) — prove the boundary to a sceptic

| Item | Outcome | Bar |
|---|---|---|
| Independent review | A second pair of eyes (paid hour or a security-minded peer) on the store-boundary authorization, the recovery-code flow and the Supabase RLS posture | Written findings, each triaged as fixed / accepted / waived with a reason |
| Distributed rate limiting | Move the per-IP throttle from in-memory to Postgres (or Upstash) so it holds across serverless instances | Two concurrent instances share one counter; test proves the 11th attempt in 15 minutes answers 429 |
| Session revocation | A `sessions_invalidated_at` check so a password change or reset invalidates older Supabase access tokens | A token issued before a password reset answers 401 on the next command |
| Database backups verified | Restore the Supabase database into a scratch project from a backup | Documented restore time, one row-count reconciliation |

Gap closed: "no external audit", "in-memory throttle", "no session revocation list".

## Week 4 (Jan 11-17) — turn the mechanism into a price

| Item | Outcome | Bar |
|---|---|---|
| Pricing pilot | The hosted tiers in the submission draft (Free self-host, Team, Scale) offered to the design partner and two warm leads | One paid or LOI-signed pilot; or a written no with the reason |
| Usage ledger | Per-organization execution spend visible in the console (provider cost + platform fee), reconciled against Nexus usage rows | The ledger total equals the sum of execution rows for a goal, to the cent |
| Case study | One page: the partner's job, what SpaceCoord replaced, the measured time and cost | Published only with the partner's written approval |

Gap closed: "no pricing line", "no stranger-has-used-it evidence".

## What is deliberately NOT planned

- Multi-region or on-prem enterprise packaging before a paying pilot exists.
- A second execution runtime before the Fireworks adapter has a paying user.
- Marketplace, plugin ecosystem, or public goal discovery: the product's claim is assurance
  inside a goal, not reach across goals.
- Any claim that evidence checks certify truth. They check that a quote occurs on the cited
  page; the acceptance decision stays human.

## How progress is reported

Every week ends with a short entry appended to `docs/implementation/P0-STATUS-<date>.md`:
what shipped (commit ids), what was verified live (commands and results), what stayed open
and why. A week with nothing verified says so.
