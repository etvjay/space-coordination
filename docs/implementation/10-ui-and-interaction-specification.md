# 10 — UI and Interaction Specification

## 1. UX objective

A project owner should understand the objective, ownership, blocked dependencies and accepted outcome without reading every chat transcript. A contributor should understand what they are responsible for, what context they may use and how to submit work. A reviewer should see the exact artifact version, evidence and checks before deciding.

Do not build a generic chat clone. Conversation may exist inside a work session, but the primary interface is the structured work and contribution lifecycle.

## 2. Primary navigation

```text
Goal Spaces
  └── [Selected Goal]
       ├── Overview
       ├── Space View
       ├── Source Spaces
       ├── Coordination Inbox
       ├── Contributions
       ├── Evidence & Reviews
       └── Settings / Members
```

MVP can use a compact left navigation and a goal header with title, objective, status and owner.

## 3. Required screens

### A. Goal Space creation

Inputs:

- title;
- objective;
- constraints;
- definition-of-done criteria with stable ids and mandatory flag.

Validation:

- objective is concrete;
- at least one criterion exists;
- each criterion has a title and a way a reviewer could inspect it.

Do not overbuild a natural-language project planner. The owner can create Source Spaces manually for the demo.

### B. Goal Overview

Show:

- objective and current status;
- definition-of-done checklist;
- Source Space cards with lead, contributor count, active tasks and operational status;
- open coordination requests;
- accepted contribution count;
- unresolved mandatory criteria.

Avoid a single arbitrary progress percentage. If displaying completion counts, show the numerator and denominator and say what is counted.

### C. Source Space detail

Sections:

- Responsibility and mandate summary;
- members and role/capability view;
- tasks and explicit dependencies;
- local drafts and published artifacts;
- incoming/outgoing coordination requests;
- execution history and safe usage metadata.

Clearly distinguish local draft from published/submitted artifacts. Do not expose other spaces' private content.

### D. Coordination Inbox

Each request card shows:

- requester and recipient spaces;
- type and title;
- linked task/criterion/artifact version;
- required output;
- state and due date if present;
- actions allowed to the current actor.

Actions are state-specific: acknowledge, respond, resolve, decline, dispute or cancel. Do not show an action the current actor is not authorized to perform.

### E. Contributions and review

A reviewer sees:

- artifact name and immutable version identifier;
- originating Source Space and task;
- creator principal and execution id;
- content hash and created/submitted times;
- source references and evidence;
- deterministic check results and limitations;
- prior review decisions.

Human decision buttons: Accept, Request revision, Reject. Require a reason for revision/rejection. Acceptance confirmation should display exact version id and criteria revision.

### F. Final dossier

Compose only from accepted artifact versions and explicit unresolved items. Include:

- executive summary;
- criteria-by-criteria state;
- findings and source references;
- known conflicts and missing information;
- verification results and scope;
- human decision and identity;
- limitations/disclaimer for fictional case.

### G. Space View

Three tabs or modes:

1. **Topology:** Goal Space, Source Spaces, active requests and required dependency edges.
2. **Trace:** timeline/causal graph for one selected coordination journey.
3. **Health:** open requests, blocked tasks, acknowledgement/resolution times and verification outcomes.

Topology node details should open the relevant Source Space/task/request, not a decorative dead end. Trace nodes should link to exact artifact versions and events.

## 4. Space View visual semantics

Use status consistently:

- neutral: draft/ready/idle;
- blue: active/in progress;
- amber: waiting/at risk/needs input;
- red: failed/rejected/blocked by failure;
- green: verified/accepted/resolved.

Do not equate `active` lifecycle with healthy status. A Source Space can be active while one or more tasks are blocked.

Show a concise diagnosis with evidence links:

> Security Review is blocked because request CRQ-… is awaiting the retention addendum from Due Diligence. The blocked task also gates the final dossier task.

Include when this status began and the last event. Do not fabricate an ETA.

## 5. Interaction rules

- All important mutations return or refresh authoritative server state.
- Pending commands show their state and do not optimistically report success before the server confirms.
- Acknowledging is not resolving.
- Submitting is not accepting.
- Verification is not acceptance.
- Acceptance is not goal completion.
- A revised artifact creates a new version and keeps prior review history.
- Event feed reconnects from durable cursor.
- Empty states explain what the user can do next.
- Failed uploads/model calls show recoverable reasons without exposing raw provider errors.

## 6. Responsive behaviour

- Desktop: persistent navigation, main workspace, optional side inspector for trace/object details.
- Tablet: collapsible navigation, topology remains readable with list fallback.
- Mobile: prioritize request inbox, task list and trace timeline; topology may become a vertically grouped list rather than a dense graph.

Do not make the topology diagram the only way to access dependencies. Provide an accessible table/list representation.

## 7. Visual direction

Aim for a serious operational product:

- restrained neutral surfaces and clear typography;
- structured information hierarchy;
- high-contrast state labels;
- subtle distinction between shared objective and local work areas;
- no neon, robot imagery, casino-like gradients or decorative network animation;
- prioritize readable traces and review evidence over dashboard decoration.

## 8. MVP screen acceptance

- Every visible button has a real supported action.
- All states come from the backend, not hardcoded percentages.
- Current actor sees only authorized actions and data.
- User can move from a Space View blocker to the exact request/task.
- User can move from accepted contribution to exact artifact version and evidence.
- Reload preserves the current state.
- Critical states are not communicated by color alone.
