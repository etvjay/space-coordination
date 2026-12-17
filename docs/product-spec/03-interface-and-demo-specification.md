# 03 — Interface and Demonstration Specification

**Version:** 0.2  
**Status:** Buildathon interface baseline

## 1. Interface objective

The application should make the coordination model understandable without requiring the user to understand agent frameworks. The primary interaction is to define an outcome, create bounded workstreams, assign contributors, resolve cross-space dependencies and review evidence-backed contributions.

Space View is not a decorative dashboard. It is the live explanation of how the work is progressing and why.

## 2. Primary navigation

1. **Goals** — list and create Goal Spaces.
2. **Goal Overview** — objective, definition of done, Source Spaces, blockers and accepted contributions.
3. **Spaces** — Source Space list, mandate, contributors, tasks, local artifacts and dependencies.
4. **Coordination** — requests assigned to or created by the current participant.
5. **Contributions** — submitted artifact versions, evidence, verification and review decisions.
6. **Space View** — topology, trace and health.
7. **Settings** — principals, memberships, mandate settings and runtime configuration where authorized.

Avoid a chat-first layout. A conversation can be an execution surface, but the product's authoritative objects are goals, spaces, tasks, requests, artifacts and acceptance decisions.

## 3. Goal Overview

Required content:

- Goal title and objective;
- owner and status;
- definition of done and acceptance criteria;
- Source Space cards with responsibility, lead, status and blockers;
- open coordination requests;
- submitted and accepted contributions;
- recent domain events;
- final outcome status.

Primary actions:

- create Source Space;
- edit criteria (with version history after work begins);
- inspect Space View;
- create/assign task;
- review submitted contribution;
- accept or request revision;
- close Goal Space when all criteria are satisfied.

## 4. Source Space page

Required sections:

- responsibility statement and mandate summary;
- authorized contributors and roles;
- context references and visibility policy;
- task list with dependency states;
- local work sessions and execution status;
- draft artifacts versus submitted artifacts;
- incoming and outgoing coordination requests;
- published decisions and contributions;
- event history.

The page must visually distinguish:

- local draft;
- published artifact;
- submitted version under review;
- accepted contribution;
- rejected or superseded version.

## 5. Coordination inbox

Each request card should show:

- request type and title;
- requester and target Source Space;
- requested output/input;
- linked task, dependency and artifact version;
- owner and due date where relevant;
- time since creation and acknowledgement;
- current state;
- actions allowed to the current principal.

The request recipient must explicitly acknowledge, decline or ask for clarification. Viewing a request does not count as acknowledgement.

## 6. Contributions and review

The contribution view should show:

- artifact title and version;
- source space, task, author and execution;
- content hash and source references;
- criteria addressed;
- evidence records;
- deterministic verification results;
- model-assisted review as advisory;
- reviewer decision and reason;
- revision history.

The reviewer must be able to open the exact submitted version being reviewed. A later draft must not silently replace it.

## 7. Space View

Space View has three primary modes.

### A. Topology View

Shows:

- Goal Space at the center/top;
- Source Spaces as bounded workstreams;
- human and agent contributors within each space;
- directed dependencies between tasks/spaces;
- published contribution edges;
- blocked or at-risk nodes derived from actual state.

Every edge must be inspectable and link to the underlying dependency, request or artifact. Do not draw edges based only on proximity or inferred semantic similarity.

### B. Trace View

The default trace is a coordination request. It shows a chronological, causal sequence:

`requested → acknowledged → work started → response/artifact submitted → reviewed → resolved → downstream unblocked`

Each row shows actor, space, time, event type, linked object and result. The user can open the exact artifact version or review decision.

The trace view must distinguish:

- domain events (durable system facts);
- execution spans (model/tool/runtime calls);
- human actions;
- inferred diagnostics (clearly labelled as derived).

### C. Health View

Show the operational condition of work without manufacturing a single score.

MVP panels:

- open requests by age;
- blocked tasks and duration;
- unresolved required dependencies;
- submitted, accepted and revision-requested artifacts;
- failed/inconclusive verification runs;
- model runs and usage when available.

Every metric must expose its definition and underlying count. For a small demo dataset, prefer raw counts and elapsed time over percentages that imply statistical significance.

## 8. Live activity

The activity list should update when a durable event is committed. Use visible timestamps and stable object links. Show connection state and the last update time. When reconnecting, replay from the last event cursor instead of pretending the UI received every event in real time.

Do not expose private prompts, internal model reasoning or unpublished content in global activity.

## 9. Revised demonstration scenario: evidence-backed vendor evaluation

### Why this scenario

A code-delivery demo would place the product directly against Factory's strongest documented Workstreams use case. A cross-functional evaluation demonstrates a broader category of work: several contributors produce different evidence and assessments, a missing input blocks downstream review, and an accountable human makes the final decision.

The scenario is deliberately a **fictional vendor evaluation using supplied sample documents**. The system is demonstrating evidence organization and coordination, not making a legally binding procurement, security or compliance determination.

### Goal

Prepare a vendor evaluation dossier for a fictional service provider against a defined set of business requirements.

Definition of done:

1. All mandatory evaluation criteria have a linked source or explicit `not evidenced` status.
2. Security/privacy and commercial workstreams have submitted their assessments.
3. Required evidence-completeness checks pass or the unresolved gaps are clearly declared.
4. Risks and limitations are recorded.
5. An authorized human reviewer records the final decision and reason.

### Source Spaces

| Space | Responsibility | Contributors |
|---|---|---|
| Requirements | Define evaluation criteria and minimum evidence required | Human owner |
| Due Diligence | Extract vendor claims and map them to source references | Fireworks-backed research agent + human |
| Security & Privacy | Assess supplied security, data handling and retention evidence against the criteria | Fireworks-backed reviewer + human reviewer |
| Commercial Review | Extract pricing, service commitments and commercial caveats | Fireworks-backed analysis agent + human |
| Decision | Assemble accepted contributions and record the final human decision | Goal owner |

The first implementation may combine one Fireworks model executor with different task instructions. Do not present separate autonomous runtimes unless they are actually running separately.

### Prepared sample inputs

Create a clearly fictional document pack:

- `vendor-overview.pdf` — company/product description and service scope;
- `security-summary.pdf` — security controls and certifications claimed by the fictional vendor;
- `pricing-sheet.pdf` — price, usage tiers and commercial terms;
- `data-processing-addendum.pdf` — initially withheld from the Due Diligence/Review spaces, supplied by a human in response to a request.

The missing data-processing addendum creates the genuine demo dependency. It must not be silently available in the initial context. The human supplies it when the request is raised.

### Demo sequence

1. Create the Goal Space and show its definition of done.
2. Create Requirements, Due Diligence, Security & Privacy, Commercial Review and Decision Source Spaces.
3. Issue distinct mandates and assign the human and agent contributors.
4. Run the Fireworks-backed Due Diligence task against the supplied initial documents.
5. Publish a versioned findings artifact with document/page/section references.
6. Security & Privacy reviews the findings and detects that data-retention terms are not evidenced.
7. Security & Privacy creates a structured `input_required` Coordination Request linked to the exact findings artifact version. The dependency blocks final security acceptance.
8. Space View shows the request, its acknowledgement state, the blocked review and the dependency's downstream effect.
9. The Goal Owner uploads the fictional data-processing addendum and routes it to Due Diligence.
10. Fireworks analyses the new document and produces a new artifact version with source references.
11. Security & Privacy reviews the new version. A deterministic checker verifies that every mandatory criterion has at least one evidence record or an explicit gap status.
12. The human reviewer accepts or requests revision. The system records the exact artifact version and decision reason.
13. Decision Space assembles the accepted contributions and produces the final dossier.
14. The Goal Owner records the final decision. Space View shows the complete trace and the resolved dependency.

### Deterministic verification

The MVP should verify structural completeness, not truth of the underlying vendor claims.

Example checks:

- every mandatory criterion has a status;
- every `evidenced` criterion links to at least one source reference;
- every source reference points to an uploaded document and a page/section anchor;
- every risk finding has severity, description and disposition/status;
- no artifact version is modified after submission;
- the final decision has an authorized human actor and reason.

The check must not claim that a vendor is secure or compliant simply because a document reference exists.

### Demo integrity

- The model call must execute against the real Fireworks API.
- The supplied documents and their contents must be available to the model only in authorized spaces.
- The missing addendum must be genuinely withheld until the human uploads it.
- The coordination request and unblock must be created through the application UI/API, not manually edited in the database.
- Event history and metrics must derive from persisted events.
- Demo fixture data must be marked as fictional.
- Any seeded static background objects must be identified as fixtures; the run being narrated must be live.
- The final acceptance action must be performed by a human principal.

## 10. Buildathon presentation

The story should take approximately this shape:

1. **Problem:** Complex work crosses people, agents and tools; owners cannot reliably reconstruct handoffs and evidence.
2. **Product:** Goal Spaces and Source Spaces govern responsibility and contributions; Space View diagnoses coordination.
3. **Live run:** Trigger actual Fireworks analysis, surface missing evidence, create a cross-space request, resolve it with a new human-supplied document, verify and accept.
4. **Nexus:** Explain how Nexus was used to build the project. Show actual usage evidence. Explain separately that the application uses the Fireworks inference API for in-product agent tasks.
5. **Limitations:** State that the buildathon MVP has one in-product Fireworks executor, not universal external-runtime federation or production-grade enterprise governance.

The official rules require a new project built during the event, meaningful Nexus use, a public GitHub repository, a working demo video with a human speaker, and redacted Nexus usage proof. Check the current rules before submission because organizers may update video instructions and eligibility details.

## 11. Demo acceptance checklist

- [ ] A Goal Space can be created with concrete criteria.
- [ ] At least three Source Spaces are provisioned with different mandates.
- [ ] At least one human and one agent principal participate.
- [ ] A real Fireworks inference task runs and yields a validated output.
- [ ] A missing evidence item creates a real cross-space request.
- [ ] The request is linked to an artifact version and required dependency.
- [ ] Space View shows the dependency and blocked state from persisted events.
- [ ] A human uploads the missing sample document.
- [ ] The model produces a new version with source references.
- [ ] A deterministic structural verification runs and records results.
- [ ] A human accepts or requests revision of the exact version.
- [ ] The final Goal Space view shows accepted contributions and decision provenance.
- [ ] All demo data is explicitly marked fictional or fixture where appropriate.
- [ ] Nexus usage is genuine and separately evidenced.
