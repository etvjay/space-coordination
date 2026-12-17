# 18 — Space View Storyboard, Design System and Static Prototype

**Owner:** LOOM (frontend design engineering seat). **Status:** reference for the Next.js implementation.
**Artifacts owned by this document:** `design/prototype.html` (self-contained static prototype, opens
offline), `design/tokens.css` (design tokens, adopted 1:1), `design/tools/verify-prototype.mjs`
(verification). The prototype is executable design: every screen, state and rule in this document is
rendered by it and checked by the verifier (§9).

**Sources (frozen, this doc extends but never contradicts):** `docs/product-definitions.md` (§5
evidence anchoring, §6 metrics), doc 03 (API/command contract + `openapi.yaml`), doc 05 (events,
Space View surfaces, health definitions), doc 06 (demo workflow, fixtures, 12-step run), doc 10 (UI
and interaction specification). Where this storyboard *proposes* something not yet decided (public
guest endpoint, `document.ingested` event type) it is labelled **PROPOSAL** and routed to the owning
seat.

---

## 1. Design system

### 1.1 Aesthetic thesis — inspectable ledger, not dashboard

The product thesis is inspectability, so the visible surface is an **instrument**: it shows its own
workings. Concretely, across every screen:

- **Monospace is reserved for machine identity.** ids, hashes, versions, event seqs, cursors,
  criterion ids (`goal-7f3a91c2`, `sha256:7b52…d9b6`, `event_seq 47`, `CRQ-0042`). Prose stays sans.
- **The event trace is always visible.** A persistent ledger rail (desktop) / collapsible strip
  (narrow) shows the durable event stream with seq, type, time; the Space View Trace tab and
  standalone trace view render the causal chain.
- **Evidence is a first-class surface.** Quote + page + locator render together in one anchor card;
  "view source page" opens the extracted page text with the quote highlighted.
- **Versions are immutable and say so.** Every submitted version carries
  `vN · IMMUTABLE · sha256:…`; supersession is a state, never a silent overwrite.
- **Mandate boundaries are visible.** Allowed/denied operation chips per space; a denied action
  renders as a visible denial ("denied by mandate (acceptance.decide)"), not a hidden button.
- **Numbers are fractions with provenance.** A bare number never appears (§5).
- No aggregate health score, no neon, no decorative network animation, no robot imagery (doc 10 §7).

### 1.2 Tokens — `design/tokens.css`

Dark-first token set, namespaced `--sc-*`: surfaces (bg-0..3, inset), ink (1..4), lines (1..3),
status fg/bg/line per state, ledger accents (`--sc-id` cyan for ids, `--sc-cursor` for seqs,
`--sc-quote` for evidence quotes), interactive, watermark/mock, typography, spacing (4px base),
radii, shadows, layout dimensions, z-index, motion, graph edges. **Adoption rule:** the Next.js app
imports/copy-pastes the `:root` block verbatim into its global stylesheet; the prototype embeds a
mirrored copy which the verifier proves identical (100 tokens, whitespace-normalized — §9). Add
tokens rather than hardcoding values in components.

### 1.3 Status semantics (frozen by doc 10 §4)

| Token state | Chip | Means | Glyph |
|---|---|---|---|
| neutral | `○ draft / ready / idle` | not started, no risk signal | ○ |
| active | `▶ in progress` | work underway — **not** a health claim | ▶ |
| waiting | `◆ at risk / needs input` | blocked on a person or input | ◆ |
| failed | `■ rejected / blocked by failure` | explicit failure | ■ |
| ok | `● verified / accepted / resolved` | terminal success only | ● |

State is never communicated by color alone: every chip carries a glyph and a word. Lifecycle
`active` is never displayed as healthy; a space can be `active` with blocked tasks (doc 05 §5A).

### 1.4 Shell and responsive behaviour

Shell: sticky goal header (title, goal id, status chip, mock badge, actor switcher, sign-in) → demo
replay control bar (prototype-only, §4.4) → left nav / workspace / ledger rail grid → footer.
Breakpoints (doc 10 §6):

| Breakpoint | Behaviour |
|---|---|
| > 1240px | nav + workspace + ledger rail |
| ≤ 1240px | ledger rail drops below workspace |
| ≤ 980px | nav becomes horizontal chip row; grids stack |
| ≤ 860px | topology switches to grouped list — the graph is never the only access path |
| ≤ 620px | single column; inbox, task list, trace prioritized; metric cards stack |

---

## 2. Component inventory (grouped by slice)

Component ids `SC-##` are the stable names for the Next.js build. "States" = loading/empty/error
variants specified in §6. Every interactive element maps to a real supported action (doc 10 §8).

### 2.1 App shell slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-01 | Goal header | goal title + mono id + status chip + rubric version; mock badge persistent, cannot be dismissed |
| SC-02 | Watermark layer | fixed diagonal "DEMO MOCK — FICTIONAL VENDOR · NOT LIVE DATA" overlay above all content, `pointer-events:none`; never removable |
| SC-03 | Actor switcher | prototype demo tool selecting viewer principal (guest/owner/SEC lead/DD lead/agent-dd); in the app this is real authn — actions render only for authorized principals (doc 10 §3D, §8) |
| SC-04 | Primary nav | Workspace (Overview, Space View, Source Spaces, Coordination Inbox w/ open count, Contributions, Trace, Event Ledger) · Outcome (Decision Dossier) · Setup & system (Goal setup, States gallery, Design system) |
| SC-05 | Event ledger rail | last N ledger rows (seq · type · time), cursor + sync footer, "simulate reconnect" demonstrates the durable-cursor catch-up (doc 05 §7) |
| SC-06 | Demo replay control bar | **prototype-only**: steps 0–12 of the doc-06 run; shows judge-sees / state-changes / screen per step; the natural advance action is actor-gated exactly like the live commands |

### 2.2 Goal Overview slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-10 | Objective panel | objective, constraints, status chip |
| SC-11 | Definition-of-done checklist | criterion id (mono) · title · mandatory flag · state (supported / missing / not-evidenced / accepted·human) · evidence link; "criteria are evaluation criteria, not certifications" |
| SC-12 | Overview metric cards | accepted contributions (÷ submitted versions), open requests, unresolved mandatory criteria — all with denominator + definition + freshness (§5 anatomy) |
| SC-13 | Source Space cards | lead, contributors, task counts (total/active/blocked), operational status distinct from lifecycle; links to SC-20 |

### 2.3 Space View slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-15 | Diagnosis banner | rule-based diagnosis with severity, affected objects (mono ids), since-timestamp, last event, recommended action, no fabricated ETA (doc 05 §6); resolved/waiting variants |
| SC-16 | Mode tabs | Topology / Trace / Health (doc 10 §3G) |
| SC-17 | Topology graph | goal node + 5 space nodes + mandate edges (goal→space), request edge SEC→DD colored by request state, dependency edge DOS←SEC; nodes link to space detail, never decorative dead ends |
| SC-18 | Topology list | the same topology as a grouped list (≤860px default; always available) |
| SC-19 | Health panel | three headline metric cards (§5) + secondary signal table (open requests, blocked tasks, time-to-resolve, verification outcomes, rework) with caveats, from doc 05 §5C |

### 2.4 Source Space slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-20 | Space card | name, key, responsibility, lead/members, mandate summary, task line |
| SC-21 | Mandate panel | allowed (green outline) vs denied (red outline, struck-through) operation chips; resource limits with usage fraction (e.g. executions 2/2 of max); context policy (goal context / published artifacts / other spaces' private drafts) |
| SC-22 | Member list | principal name, role, mono principal id; agent principals show model |
| SC-23 | Task & dependency table | per task: state chip + dependency rows (`dep-xxx requires …` — satisfied/pending→blocked) |
| SC-24 | Documents table | file, version+date, pages, sha256, extraction status; withheld doc tagged `WITHHELD→HUMAN-SUPPLIED` |
| SC-25 | Execution history | execution id, agent, model, provider request id, tokens out vs mandate cap, status; safe-usage note (worker credentials, never service-role key) |

### 2.5 Coordination slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-30 | Request card | requester→recipient, type, title, description, required output, linked objects (task/version/dependency, mono ids), state chip + since, due (or explicit "none set"), measured latencies (n=) |
| SC-31 | Lifecycle track | created → acknowledged → responded → resolved; per stage time + actor; "acknowledgement does not satisfy the dependency" note (doc 05 §9) |
| SC-32 | Actions row | state- and actor-specific commands only (acknowledge / respond / resolve…); guests see sign-in prompts; unauthorized principals see visible denial |

### 2.6 Contribution & review slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-40 | Version header | artifact name + `vN · IMMUTABLE · sha256:…` badge (+ `· SUPERSEDED` when applicable) + state chip |
| SC-41 | Origin panel | artifact id, version id, hash, created/submitted times, submitting principal (human or agent), originating execution + token usage, space/task |
| SC-42 | Findings table | criterion id → finding state (supported / supported—caveat / missing / not-evidenced) → anchor (doc · page · locator + "view page") → check reference |
| SC-43 | Evidence anchor card | `evidence_type: document_quote` · document id + name + FICTIONAL tag · page · locator · criterion id · verbatim quote block · deterministic check result + scope note ("proves presence at position, not authenticity/currency/correctness" — product-definitions §5) |
| SC-44 | Check card | check id, check name, PASS/FAIL, started→finished, detail with counts, scope limitation; checks attach to the exact version |
| SC-45 | Decision panel | appears only when a decision is actionable; Accept / Request revision / Reject; reasons required for revision/reject; verification-passed ≠ acceptance stated on the surface |
| SC-46 | Human decision record | `HUMAN DECISION — accepted` badge + named principal + mono principal id + timestamp + reason + criteria revision + verification run + exact version; prior decisions preserved (v1: "superseded before decision") |
| SC-47 | Document viewer modal | extracted page text with quoted passage highlighted; FICTIONAL notice; quote must match the anchor exactly |

### 2.7 Trace slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-50 | Trace header | trace id, origin→recipient, journey summary |
| SC-51 | Causal chain timeline | one node per event on the trace: mono type, aggregate id, event time **and** elapsed since request creation, actor (human/agent/system), seq, data; causation nodes emphasized; human-decision nodes visually distinct; nodes link to the exact object/version (doc 05 §5B) |

### 2.8 Dossier slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-55 | Dossier view | composes only accepted versions + explicit unresolved items (doc 10 §3F): executive summary, criteria-by-criteria table with anchors + decision column, verification results & scope, conflicts/missing list, human decisions, limitations + fictional-case disclaimer |

### 2.9 Goal creation slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-60 | Goal setup form | title, objective (concrete), constraints, DoD criteria with stable ids + mandatory flag; validation hints per doc 10 §3A; deliberately not an NL planner |

### 2.10 Identity slice (guest-first)
| id | Component | Purpose / key rules |
|---|---|---|
| SC-65 | Guest banner | on Space View for guests: "public, read-only — sign in only to act" |
| SC-66 | Sign-in modal | fired from an action affordance; explains *why identity is needed for this specific action*; offers demo principals (prototype) / real IdP (app) |
| SC-67 | Action gate | replaces buttons for guests: "Sign in to acknowledge…"; for unauthorized principals: visible denial with capability/mandate reason |

### 2.11 System states slice
| id | Component | Purpose / key rules |
|---|---|---|
| SC-70 | Skeleton loader | shimmer blocks + "loading from durable projection…"; never optimistic content |
| SC-71 | Empty state | glyph + headline + one-paragraph *teaching* copy + next-action button |
| SC-72 | Error box | stable error code (mono) + plain-language message + recovery buttons + request_id; no stack traces, no raw provider errors (doc 03 §1) |
| SC-73 | Reconnect strip | ledger sync footer: "connection dropped — replaying persisted events after cursor N…" then recovery; the durable-cursor contract made visible (doc 05 §7) |

---

## 3. Route map — screens ↔ endpoints

Marker legend: **[O]** = path exists in `docs/implementation/openapi.yaml`; **[D3]** = listed in the
doc 03 §3 MVP endpoint inventory but not yet in `openapi.yaml` (doc 03 §9 says the file is
intentionally partial and must be extended to match actual routes — API seat owns that update).
`cap` = capability required (doc 03 §6). Guest column: what a signed-out visitor sees.

| Screen (components) | Next.js route | Prototype hash | Feeding endpoints | cap | Guest |
|---|---|---|---|---|---|
| Public Space View (SC-01,02,15..19,65) | `/view/[goalId]` **PROPOSAL** | `#/space-view` | `GET /api/v1/public/goals/:goalId/space-view` **PROPOSAL** (redacted projection of `GET /goals/:goalId/space-view` [O] — see §7) + `GET /goals/:goalId/events` [O] (public-visibility events only) | none (read) | full read-only value |
| Sign-in (SC-66) | `/login?next=…` (modal in prototype) | modal | identity provider; then session → principal resolution (doc 03 §2) | — | n/a |
| Goal setup (SC-60) | `/goals/new` | `#/goal-new` | `POST /api/v1/goals` [O]; `POST /goals/:id/activate` [D3] | `goal.create`, `goal.activate` | prompt |
| Goal Overview (SC-10..13) | `/goals/[goalId]` | `#/overview` | `GET /goals/:goalId` [O]; `GET /goals/:goalId/overview` [D3] | `goal.read` | read |
| Space View (SC-15..19) | `/goals/[goalId]/space-view` (`?tab=topology\|trace\|health`) | `#/space-view` (+`?step=N` replay) | `GET /goals/:goalId/space-view` [O]; `GET /goals/:goalId/events?after=` [O]; `GET /goals/:goalId/traces/:traceId` [D3] | `space_view.read`, `event.read`, `trace.read` | read (redacted) |
| Source Spaces list (SC-20) | `/goals/[goalId]/spaces` | `#/spaces` | `GET /goals/:goalId/overview` [D3] (spaces summary) | `goal.read` | read |
| Source Space detail (SC-21..25) | `/goals/[goalId]/spaces/[spaceId]` | `#/space/:id` | `GET /api/v1/spaces/:spaceId` [D3] (+ tasks/requests/executions embedded or via overview/space-view) | `space.read` | read, private drafts hidden |
| Coordination Inbox (SC-30..32) | `/goals/[goalId]/inbox` | `#/inbox` | `GET /goals/:goalId/space-view` [O] (request states); `POST /coordination-requests/:id/acknowledge` [D3]; `POST /coordination-requests/:id/responses` [D3]; `POST /coordination-requests/:id/resolve` [D3] | `coordination.respond` / `coordination.resolve` | read; actions → sign-in |
| Contributions list (SC-40) | `/goals/[goalId]/contributions` | `#/contributions` | `GET /goals/:goalId/overview` [D3] (+ space reads for authorized artifacts) | `goal.read` | read |
| Version detail — evidence & review (SC-40..47) | `/goals/[goalId]/contributions/[versionId]` | `#/contributions/:versionId` | `GET /spaces/:spaceId` / artifact version read [D3]; `POST /artifact-versions/:versionId/verification-runs` [D3]; `POST /artifact-versions/:versionId/acceptance` [D3] | `verification.run`, `acceptance.decide` | read; decide → sign-in |
| Trace (SC-50,51) | `/goals/[goalId]/traces/[traceId]` | `#/trace/:traceId` | `GET /goals/:goalId/traces/:traceId` [D3] (+ `GET /goals/:goalId/events` [O] for catch-up) | `trace.read` | read |
| Event Ledger (SC-05 full) | `/goals/[goalId]/events` | `#/events` | `GET /goals/:goalId/events?after=<seq>` [O] | `event.read` | read (public-visibility events) |
| Decision Dossier (SC-55) | `/goals/[goalId]/dossier` | `#/dossier` | `GET /goals/:goalId` [O] + `GET /goals/:goalId/overview` [D3] (+ accepted version reads) | `goal.read` | read |
| Settings / Members (deferred) | `/goals/[goalId]/settings` | — | membership/mandate endpoints [D3] — deferred, not in MVP demo path | `membership.grant` etc. | prompt |

Commands behind the demo's mutations (for completeness): `POST /coordination-requests` [O],
`POST /goals/:goalId/source-spaces` [O], `POST /goals/:goalId/documents` [D3],
`POST /documents/:id/extract` [D3], `POST /spaces/:spaceId/tasks` [D3],
`POST /tasks/:taskId/executions` [D3], `POST /spaces/:spaceId/artifacts` [D3],
`POST /artifacts/:artifactId/versions` [D3], `POST /artifact-versions/:versionId/submit` [D3].
All mutations: `Idempotency-Key` header (doc 03 §1/§7); pending commands show state, never
optimistic success (doc 10 §5).

**Open items routed to owning seats** (this storyboard does not decide them): (1) extend
`openapi.yaml` with the [D3] routes actually built (API seat, doc 03 §9); (2) public guest endpoint
shape + goal visibility flag (§7 PROPOSAL, API seat); (3) `document.ingested` / `document.extracted`
event types (§4 note, events seat).

---

## 4. The 12-step demo run, screen by screen (doc 06 §6)

The prototype replays exactly this table: its control bar carries the same step numbers, screens,
judge-sees and state-changes text (single source: the `STEPS` fixture in `design/prototype.html`,
verified by §9). URLs: Next.js route (fixture goal `goal-7f3a91c2`) · prototype deep link
(includes `?step=N` so any moment is directly linkable, e.g. `#/space-view?step=6`).

| Step | Screen (URLs) | What the judge sees | State changes (persisted) |
|---|---|---|---|
| 1 · Create & activate Goal Space | Goal setup → Overview<br>`/goals/new` → `/goals/goal-7f3a91c2` · `#/goal-new` → `#/overview` | Owner defines title, objective, constraints and 5 mandatory criteria with stable ids; activates. Header flips draft→active; criteria table renders with rubric v1. | `goal.created`, `goal.activated`; rubric frozen |
| 2 · Provision Source Spaces | Spaces list + space detail<br>`…/spaces` · `#/spaces` | 5 bounded spaces with leads, members and **mandates** — agent mandates visibly deny `acceptance.decide`, `mandate.issue`, `goal.close`; 4 tasks; dossier task already waits on review task. | 5× `source_space.created` + `mandate.issued`; 4× `task.created`; `dependency.created` (T-401←T-201); `task.blocked` (T-401 waiting) |
| 3 · Upload initial packet | DD space detail<br>`…/spaces/space-02-dd` · `#/space/space-02-dd` | 4 fictional PDFs with sha256, page counts, extraction status. **The retention addendum is provably absent** (verifier asserts its absence at this step). | 4 documents stored + page text extracted; hashes computed |
| 4 · Execute Due Diligence analysis | DD space detail (executions)<br>`…/spaces/space-02-dd` · `#/space/space-02-dd` | Real execution record: exec id, model, provider request id, token usage vs mandate cap (1,265/4,000), findings, limitations. Output is a **DRAFT** artifact v1 — not verified, not accepted. | `task.started` ×2; `execution.queued/started/completed/usage_reported`; `artifact.created` (v1 draft) |
| 5 · Submit for review | Version detail v1<br>`…/contributions/ver-01` · `#/contributions/ver-01` | v1 freezes: `v1 · IMMUTABLE · sha256:9f31…c8a5`; enters review. "Submitting ≠ accepting" labelled on the surface. | `artifact.submitted`; `task.completed` (T-101, T-301); `task.started` (T-201) |
| 6 · Cross-space request → real block | Space View (topology + diagnosis)<br>`…/space-view?tab=topology` · `#/space-view?step=6` | SEC agent execution finds the retention gap, opens `input_required` to DD. Topology shows the request edge (SEC→DD) + `dep-201 gates T-201`; T-201 turns blocked; diagnosis banner names cause, affected tasks (T-201, T-401) and start time. Health: completeness 3/5, block ongoing, no ack yet. | `execution.completed`; `coordination.requested` (trace TR-0042); `dependency.created`; `task.blocked` (T-201) |
| 7 · Acknowledge | Inbox<br>`…/inbox` · `#/inbox?step=7` | Request card open→acknowledged with actor + time; lifecycle track advances one stage; **acknowledgement ≠ resolution** stated; dependency still blocked. | `coordination.acknowledged` (ack latency 6m 07s, n=1) |
| 8 · Human supplies withheld addendum | Inbox + DD documents<br>`…/inbox` · `#/inbox?step=8` | Human (M. Osei) uploads `northstar-data-retention-addendum.pdf` — a document that did not exist in the space — tagged `WITHHELD→HUMAN-SUPPLIED`, and responds with the document reference. Request → responded, **not** resolved. | `document.ingested` † (doc-05, human actor); `coordination.in_progress`; `coordination.responded` |
| 9 · New version + deterministic check | Version detail v2<br>`…/contributions/ver-02` · `#/contributions/ver-02?step=9` | Agent analyses the new page text; **new version** `v2 · IMMUTABLE · sha256:7b52…d9b6` (v1 untouched, marked superseded). Evidence anchor card: doc-05 · page 1 · locator · verbatim quote; VR-01 PASS ("quote found on page 1; criterion id matches rubric v1"). Completeness 4/5. | `execution.*`; `artifact.version_created`; `artifact.submitted` (v2); `artifact.superseded` (v1); `verification.passed` (VR-01) |
| 10 · Resolve & unblock | Trace<br>`…/traces/TR-0042` · `#/trace/TR-0042?step=10` | SEC reviewer (human) explicitly resolves. Dependency satisfied, T-201 unblocked after 24m 13s. Trace shows the whole causal chain with elapsed times: request → ack → human document → v2 → check → resolve. | `coordination.resolved`; `dependency.satisfied`; `task.unblocked` |
| 11 · Evidence-completeness check | Version detail v2<br>`…/contributions/ver-02` · `#/contributions/ver-02?step=11` | VR-02 runs **on the exact version**: "4 of 5 criteria mapped · 1 explicit gap recorded (security_assurance)" — counts with denominator, never a bare score. Decision panel appears: verification passed ≠ acceptance. | `verification.started`; `verification.passed` (VR-02 on ver-02) |
| 12 · Human acceptance → dossier | Version detail → Dossier<br>`…/contributions/ver-02` → `…/dossier` · `#/contributions/ver-02?step=12` → `#/dossier` | S. Reyes (human) opens the source page in the viewer, records **Accept** with reason — badge `HUMAN DECISION — accepted` + name + time + principal id, never an automatic "approved". T-401 unblocks; owner assembles the dossier **from accepted versions only**; owner records the outcome decision (human); goal completes with the explicit gap carried. | `acceptance.accepted` (ver-02, human); `task.completed`/`unblocked` chain; dossier `artifact.created`+`submitted`+`acceptance.accepted` (human); `goal.completed` |

† **`document.ingested` is a storyboard PROPOSAL**, not in the frozen doc-05 taxonomy. In the
prototype it renders in the ledger with a distinct style and an explicit "proposed extension" tag,
and the events view footnotes it. Events seat should either add it to the taxonomy or the UI will
surface ingestion only via object state (documents panel), not the ledger. No other event types
outside doc 05 §3 are used.

**4.4 Mapping note.** Doc 06 §6 defines step 11 as "Verify and accept" and step 12 as "Assemble the
outcome". This storyboard splits the presentation into step 11 (deterministic completeness check)
and step 12 (human acceptance + dossier assembly) so the human decision gets its own replay state
and its own screen moment — a cosmetic renumbering only; all doc-06 content and order are unchanged.

**4.5 Replay control (prototype-only).** The control bar lets any viewer step 0→12 and read each
step's judge-sees/state-changes/screen — a storyboard that runs. In the live app the same
transitions are real commands with `Idempotency-Key`, server-authorized, returning authoritative
state (doc 03); nothing in the live UI may fake a transition.

---

## 5. Metrics design — never a bare number

Frozen definitions (product-definitions §6; doc 05 §5C). Every metric rendering — headline cards,
overview cards, dossier counts — uses one anatomy (component: metric card, `data-num`/`data-den`
attributes; verified §9):

```
┌───────────────────────────────────────────────────────────────┐
│ LABEL                              as of 14:12:30Z · cursor 67│  ← freshness = event time + seq
│ 4/5  of 5 mandatory criteria (rubric v1)                       │  ← value ALWAYS with denominator
│ n=5 criteria (rubric v1) · gaps recorded explicitly: security_…│  ← sample size + gap names
│ Definition. Required criteria with valid mapped evidence ÷ …   │  ← frozen definition inline
│ Never a bare number: numerator/denominator, sample size and   │
│ freshness are part of the value.                              │
└───────────────────────────────────────────────────────────────┘
```

| Metric | Numerator / denominator | Sample-size rule | Freshness | Caveats rendered |
|---|---|---|---|---|
| Acknowledgement latency | first valid acknowledgement − request creation, per request; shown "X of Y acknowledged requests" | n<3 → individual values only, median withheld (doc 05 §5C); n=0 renders "nothing to measure", never 0m | event `occurred_at` + cursor | opening a page is not acknowledgement |
| Blocked duration | task.blocked → task.unblocked per task; ongoing blocks show elapsed **since the block event** (marked ongoing) | per-task values, n = block instances; individual values until n≥3 | latest ledger event | recompute from dependency state; ongoing ≠ resolved; never averaged as zero |
| Evidence completeness | criteria with valid mapped evidence ÷ total **mandatory** criteria (rubric id shown) | denominator itself is the population (n=5); gaps listed by criterion id | verification finish time + cursor | coverage ≠ correctness ≠ acceptance (three levels, product-definitions §6); gap names always listed |

Secondary health signals (Space View → Health, from doc 05 §5C) follow the same rule: open requests
(count of states), required blocked tasks (÷ tasks), time to resolve (per request, unresolved never
averaged), verification outcomes (passed/failed/inconclusive/error kept separate), artifact rework
(revision-requested/rejected only; superseded ≠ rework). **No aggregate health or productivity
score anywhere** — frozen decision.

Zero-state rule: a metric with no samples renders the definition plus "nothing to measure yet" and
the denominator population (e.g. "of 0 acknowledged requests"), never a fabricated 0 value that
implies measurement.

---

## 6. Loading, empty and error states — every surface

Rules (doc 10 §5): loading never fakes content; empty states **teach** the next action; error
states show a stable code + plain message + recovery + `request_id`, never stack traces or raw
provider errors; all states come from backend state. Rendered end-to-end in the prototype's States
gallery (`#/states`, 11 surfaces × 3 states, verified).

| Surface | Loading | Empty (teaches) | Error (code → recovery) |
|---|---|---|---|
| Goal setup form | n/a (local) | field examples + validation hints | `422 VALIDATION_FAILED` → field-level reasons, body preserved |
| Goal Overview | skeleton: objective + checklist blocks | "No Goal Space yet" → create goal (owner) | `404 GOAL_NOT_FOUND` → goal picker / create |
| Space View (each tab) | skeleton + "loading from durable projection" | no goal → create; goal w/o spaces → topology shows goal node + provisioning CTA | `503 PROJECTION_UNAVAILABLE` → refetch projection then events after cursor (doc 05 §7) |
| Source Spaces list | skeleton cards | no spaces → explain provisioning + mandate concept | `503` → retry with backoff |
| Source Space detail | skeleton sections | no tasks/executions/requests → who creates them, what lands here | `404 NOT_VISIBLE` (404, not 403, for invisible objects — doc 03 §5) → back to spaces |
| Coordination Inbox | skeleton cards | no requests → what lands here, why (no chat-transcript magic) | `409 STATE_CONFLICT` → show authoritative server state, re-render actions |
| Contributions list | skeleton table | no versions → draft→submit lifecycle explainer | `502 UPSTREAM_UNAVAILABLE` → retry, keep prior content |
| Version detail (evidence/review) | skeleton + anchor card placeholder | v1: "no anchor for retention_deletion — that is the point of the demo" | `429 RATE_LIMIT_EXCEEDED` (verification) → recoverable reason + retry affordance |
| Trace | skeleton timeline | no traces → what a trace is, when TR ids appear | `404 TRACE_NOT_FOUND` → refetch events after cursor |
| Decision Dossier | skeleton sections | no accepted versions → dossier cannot compose; what's pending | `503` → retry; never compose from unaccepted versions |
| Event ledger / feed | catching-up strip + cursor | empty before goal creation | subscription drop → reconnect strip: replay persisted events after last applied seq (SC-73) |
| Public guest view | skeleton (redacted projection) | same as Space View empty states | `404` → public-link explainer |
| Sign-in modal | pending state on submit | no sessions: value already delivered read-only | IdP unavailable → read-only continues, action deferred with explanation |

---

## 7. Guest-first design — value before identity (axis 8)

**Principle:** a signed-out visitor gets the full inspectable surface first; identity is requested
only at the moment an action needs an accountable principal. Nothing valuable is gated behind login.

1. **Public read-only route** `/view/[goalId]` (prototype: the default state — every viewer starts
   as Guest on Space View). Guests see: topology (+list), trace, health metrics with denominators,
   evidence anchors, version identities, the dossier. Hidden for guests: other spaces' private
   drafts (same as for members — context policy), member-only notes, and every mutating affordance.
2. **Action gates instead of dead buttons.** Where a member sees a command, a guest sees
   "Sign in to acknowledge / upload / respond / accept" (SC-67). The sign-in modal (SC-66) states
   *why identity is needed for that action*: requests, uploads and acceptance decisions record
   **who** did them — accountability is the reason, not gating for its own sake.
3. **Endpoint shape (PROPOSAL to API seat):** goal gains `visibility: "public-read"` (demo goal sets
   it). `GET /api/v1/public/goals/:goalId/space-view` returns the same projection as
   `GET /goals/:goalId/space-view` [O] minus private/member-only content; public consumers may read
   the goal's `goal_participants`-visibility events (doc 05 §8 privacy rules unchanged — private
   events never broadcast). No mutation is reachable unauthenticated (doc 03 §2).
4. **Deep-linkable evidence:** every read-only surface carries stable URLs, so a guest (or a judge,
   or an auditor) can be sent directly to `…/contributions/ver-02` or `…/traces/TR-0042`.

---

## 8. Mock-labelling and honesty rules (prototype + demo UI)

- Fixed diagonal watermark overlay on every screen (above modals, `pointer-events:none`) reading
  "DEMO MOCK — FICTIONAL VENDOR · NOT LIVE DATA"; persistent header badge; per-surface notice
  strips; `MOCK` tags on fixture records; `FICTIONAL` tags on every fixture document.
- Vendor is fictional "Northstar Data Systems"; no real vendor names; no certification logos or
  real-looking attestations — the fixture security summary explicitly records "no independent
  assurance included; not evidenced".
- No `APPROVED` badge anywhere (verifier asserts the word's absence). Acceptance renders only as a
  **human decision record**: named principal + timestamp + reason + exact version. Owner outcome
  decision likewise names its human.
- No invented live metrics: all numbers are fixture-replay values with denominators and mock tags;
  the prototype's toasts label replayed events as mock.
- Honest empty/error states instead of blank panels (§6).

---

## 9. Verification — how the design is checked

```bash
npm i jsdom                       # once, anywhere
JSDOM_PATH=$PWD/node_modules/jsdom node design/tools/verify-prototype.mjs
```

`design/tools/verify-prototype.mjs` (Node, no repo dependencies beyond jsdom) checks: (1) the HTML
parses (parse5 via jsdom) and both inline scripts execute with zero errors; (2) zero external
network references — no `http(s)` except the SVG namespace identifier inside the watermark data-URI
(which is never fetched), no `src=`/`<link>`/`@import`/`fetch`/`XMLHttpRequest`; (3) all 12 steps
are represented — control-bar step N/12, each step's screen renders, per-step content markers
(incl. that the withheld addendum is **absent** at step 3 and present at step 8); (4) every metric
display carries `data-num`/`data-den` + rendered denominator + definition + freshness + sample
size, at multiple steps; (5) `tokens.css` and the prototype's inline token block are identical
(100 tokens); (6) watermark discipline (DEMO MOCK ≥ 8 occurrences, no `APPROVED`); (7) every `#/`
route referenced resolves in the ROUTES registry. **Current result: 47/47 checks pass.**

---

## 10. Adoption notes for the Next.js implementation

1. **Tokens:** copy `design/tokens.css` `:root` into the app's global styles (or import it); use
   only token variables in components. Keep the prototype mirror in sync (verifier enforces).
2. **Component mapping:** SC-ids → app components 1:1 (`SC-43 EvidenceAnchorCard`,
   `SC-31 RequestLifecycle`, `SC-15 DiagnosisBanner`, …). The prototype's render functions are the
   behavioural spec: same content, same ordering, same states.
3. **Routes:** hash routes map to the Next.js routes in §3; keep `?tab=` and per-step deep links
   (`?step=` becomes real state URLs in the live app — the replay control itself is not shipped).
4. **Actor model:** replace the actor switcher with real session/authn; the *gating logic* stays —
   actions render only for authorized principals, guests get action gates, denials are visible.
5. **Live data contract:** all states from backend projections + durable event feed (doc 05 §7);
   no optimistic success; the ledger rail's reconnect strip implements the cursor catch-up.
6. **Do not ship:** the demo replay control bar and the States/Design gallery are reference
   surfaces for the crew and judges; keep them behind a demo flag if shown at all.
