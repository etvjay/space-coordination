# HackerSquad submission draft — SpaceCoord (Fireworks Ultra-fast Buildathon)

Draft of every Builder Portal field, ready to paste. Written for someone who never watched us
build. Verify each link as a stranger before submitting; keep the timestamped receipt.

## Deadline (from the portal, 2026-12-20)

The submission form closes **Sunday, December 20 at 8:59 PM PST = Monday, December 21,
04:59 UTC**. That is the binding time (the site's /what-to-submit page). The per-builder items
(Nexus Account ID, two Nexus screenshots, social profiles, "I'm ready to submit") and the
per-project items (details + GitHub link, team/track/model category, one demo video recorded
in your own voice — human speaker required, AI voiceover makes the entry ineligible) must all
be in before it closes.

## Form fields

- **Project name:** SpaceCoord — coordination and assurance for human-agent work
- **Short description (180 characters max, paste as-is — 154 chars):** Project owners
  coordinating humans and AI agents on one outcome: who owns each deliverable, which handoffs
  resolved, whether agent work traces to sources.
- **Nexus Account ID:** jaydearcadian (profile: nexus.fireworks.ai/settings/profile — keep the
  ID visible in both screenshots, hide API keys, email and billing)
- **How Nexus was used (usage note):** build-time: Hermes Agent, the coding agent that wrote
  the schema, store, API and tests with me reviewing every commit, routed through Nexus Auto
  (provider fireworks, model `auto`); in-product: the SpaceCoord agent runtime calls the same
  `auto` router server-side for every execution, so the serving open-weight model, latency
  and cost are recorded per execution row.
- **Track:** Indie
- **Model option:** Open-weight only (Nexus Auto, model `auto`; every build-time and
  in-product call was served by Fireworks-hosted open-weight models)
- **Coding agent:** Hermes Agent, routed through Fireworks Nexus Auto
- **Team roster:** [builder name / etvjay — solo]
- **GitHub repo URL:** https://github.com/etvjay/space-coordination
- **Live demo URL:** https://space-coordination-chi.vercel.app (guest Space View:
  /view/cd3f029c-4824-4b08-a546-de34de4fa2a4 — no login)
- **Judging-partner contact consent:** tick it yourself in the portal (human action)

## Project description (paste as-is)

> When an outcome depends on several people and AI systems, the hard part is not generating
> the work — it is answering, at acceptance time: who owned each deliverable, whether every
> handoff was actually resolved, and whether what the agent produced traces back to real
> sources. Chat threads and shared docs cannot answer that. SpaceCoord can.
>
> SpaceCoord is a coordination and assurance system for collaborative human-agent work. A
> project owner opens a Goal Space with explicit acceptance criteria. Work happens in
> independently governed Source Spaces with mandates that scope what each agent may do, which
> models it may call, and which documents it may read. Agents draft; humans accept. Every
> draft is versioned and immutable once submitted; a deterministic verifier checks that each
> evidence quote actually appears on the cited page of the cited document; acceptance is a
> human-only decision that agents cannot perform. A public Space View shows tasks, requests,
> dependencies and three measured health metrics in real time, and the decision dossier
> composes only from accepted versions plus an explicit list of unresolved items — so a
> stranger can audit the outcome without trusting anyone's summary.
>
> The demo is a full vendor evaluation (fictional "Northstar Data Systems"): five PDFs are
> ingested and page-extracted, a Fireworks-hosted open model drafts findings with
> page-anchored evidence through Nexus Auto, deterministic checks verify the anchors, and a
> human accepts or sends back for revision. The first live run failed verification honestly
> (an uncovered criterion and a paraphrased quote) and was recorded as revision-requested;
> the next runs passed 3/3 and were accepted — that failure trail is deliberately left in the
> demo because the ability to say no is the product.
>
> Anyone can create an account self-serve at /signup (real Supabase Auth user plus a personal
> workspace, eight one-time recovery codes shown once, verified live); a brand-new account ran
> the entire loop in a browser on production on 2026-12-20 (goal → Source Space → PDF upload →
> task → create agent principal → issue mandate → Run agent on Nexus Auto → submit → verify →
> accept → assemble dossier). Operators drive the whole lifecycle two ways: in the browser
> through /signup or /signin and the owner console (create Source Spaces, upload documents,
> create tasks, drive task transitions, create an agent principal and its mandate, run the
> agent, review the draft: submit → verify → accept → assemble the dossier, grant
> per-Source-Space roles, recover a password with a recovery code), or fully headless through
> the zero-dependency `spacecoord` CLI (auth incl. forgot/reset/verify, member
> list/grant/revoke, agent create, goal, space, document, task, run, verify, accept, dossier export,
> one-command demo) with --json envelopes, idempotency keys and clean exit codes, or from an
> agent host through the bundled MCP server (`mcp/spacecoord-mcp.mjs`: 8 tools, read-only by
> default, writes gated behind an explicit opt-in, no acceptance tool) — all over the same
> public API the app itself uses. Authorization has two layers: tenant isolation (another
> organization's ids answer 404) and per-Source-Space membership roles inside an organization
> (a member scoped to one Source Space is refused in a sibling space, cannot grant a role
> above its own, and loses access on its next command after revocation — verified live).
>
> Stack: Next.js 15, Postgres (Supabase) with schema-level invariants and triggers, no ORM,
> Supabase Auth sessions with role-scoped capabilities, Fireworks Nexus Auto for all model
> calls. Public repo with 44 test files and 397 tests, CI green on every push, honest-limits
> sections in the README (including the one thing that needs a mail provider: emailed reset
> and verification links; password reset works today with one-time recovery codes).
>
> Pricing hypothesis (proposed, to confirm with the first design partners — not validated):
> self-host is free under MIT; the hosted Team tier is $99 per organization per month (up to 5
> members, 10 active Goal Spaces, per-Space roles, the audit trail) with model executions
> passed through at provider cost plus a 20% platform fee; Scale adds SSO and longer
> retention on a usage contract. Design-partner pilots run free for 90 days in exchange for
> weekly feedback and a written case study. The four-week plan to get there — mail provider,
> cross-org invitations, npm SDK and MCP server, independent review, pricing pilot — is
> published at `docs/submission/post-buildathon-plan.md`. Built with an AI coding crew (Hermes Agent through Nexus Auto) with human review of
> every commit; all demo data is fictional and labelled.

## Rubric alignment (Indie track: User value 40 / Technical 30 / Presentation 25 / Documentation 5)

**User value (40%).** Who: the project owner running a vendor evaluation across parallel
human and agent workstreams, where every acceptance decision has to trace back to a source
document. The benefit, with measured parts and assumed parts separated:

| | Measured on the live demo | Assumed baseline (stated) |
|---|---|---|
| Packet | 5 documents, 11 pages (`demo-fixtures/pdf/manifest.json`) | an analyst reads the same 11 pages with a 3-criterion checklist |
| Agent pass | $0.0005–$0.0065 per execution (11 executions, $0.0297 total, Space View `agent_activity`) | — |
| Time | 2.2–7.1 s per execution | 20–40 min of analyst time to locate the same verbatim quotes (≈3–5 min/page, no interruptions) — **assumption** |
| Cost of that step | under a cent | $20–$40 at a $60/h loaded rate — **assumption** |
| Output | 3/3 required criteria covered with verbatim page-anchored quotes (evidence completeness 3/3) | same quotes, hand-copied |

What changes for the user: the analyst stops searching and starts deciding (accept or reject
with the quote, document and page in front of them). What adoption costs: a browser and a
signup (self-serve at `/signup`), or the zero-dependency CLI / MCP server; one provider key
for runtime inference. Adoption barriers we name rather than hide: a team has to move its
acceptance ritual into a Goal Space; mail-based verification needs a provider key; a principal
belongs to one organization.

**Technical execution (30%).** Working end to end on production: 44 test files / 397 tests,
CI green, real Postgres migrations tested in PGlite, immutable submitted versions and
append-only events enforced by triggers, deterministic evidence checks (a quote must occur
verbatim on the cited page), tenant isolation at the store boundary (404 across
organizations), per-Source-Space roles with no escalation, an honest mock mode that refuses
to fake a model call (`MOCK_UNSUPPORTED`). Failure cases and limits are written down in the
README honest-limits section and `docs/REPRODUCE.md` §6. Evidence: `docs/implementation/`.

**Presentation and demonstration (25%).** `docs/submission/video-script.md`: four beats
matching the portal's demo guide (problem and who, design and Nexus use with the coding agent
and model option, a real run on screen, "My favorite feature about Fireworks Nexus is…"),
~3:30 for a 4-minute target, recorded by the builder as themselves.

**Documentation (5%).** `docs/REPRODUCE.md` (fresh-clone outputs, mock and live mode, model
and configuration details, how to reproduce each reported number), `README.md` quickstart,
`docs/implementation/openapi.yaml` (32 paths), `docs/cli.md`, `docs/mcp.md`, and the
`docs/implementation/P0-STATUS-*.md` close-outs with commit ids.

**Required for both tracks.** Proof of Nexus use: `docs/submission/nexus-proof.md` (Analytics
→ Usage and Savings screenshots with the Account ID visible, owner action). Demo video: human
speaker, no AI voiceover.

## Pre-submit checklist

- [ ] Video recorded INSIDE HackerSquad (camera + mic), processed and selected — script:
      `docs/submission/video-script.md`
- [ ] Nexus Analytics + Savings screenshots attached — checklist: `docs/submission/nexus-proof.md`
- [ ] Live links open as a stranger: landing, guest view, dossier, repo, CI
- [ ] Repo README quickstart from a fresh clone works — verified 2026-12-20 in mock mode:
      `npm install` 8 s, `next build` ok, `/` `/signup` 200, `/api/health` mode mock, goal
      create 201 `simulated: true`, Space View 200, `POST /demo-run` 409 `MOCK_UNSUPPORTED`
      (`docs/REPRODUCE.md` §1)
- [ ] Judging-partner consent checkbox ticked by the builder
- [ ] "Submit for judging" pressed; receipt screenshotted with timestamp
- [ ] Optional Nexus Resets challenges still open on the site (owner actions, 2026-12-20):
      Challenge 01 "Record a builder intro" (open) and Challenge 03 "Submit a community demo"
      (open — Savings tab + Usage screenshots, then the problem and demo) at
      ultra-fast-buildathon.fireworks.ai/dashboard/get-nexus-resets
- [ ] Live links left untouched through the judging window (no destructive re-seeds)
