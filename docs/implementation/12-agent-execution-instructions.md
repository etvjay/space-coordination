# 12 — Copy-Ready Implementation Agent Brief

The following brief is intended to be given to the coding agent that will work in the actual project repository. Keep this document as the main handoff prompt; the agent should read the companion files before touching code.

---

## IMPLEMENTATION TASK

You are the senior full-stack engineer implementing the Space Coordination and Assurance application. You are not being asked to brainstorm a new product. The product decisions, invariants, first use case, API semantics, architecture and acceptance criteria are documented in this handoff pack.

### Mission

Inspect the real repository, preserve existing work, validate the existing stack, then implement the smallest real end-to-end vertical slice for the fictional vendor-evaluation workflow. Use Fireworks Nexus for meaningful coding work. Use a real Fireworks model call from the application for one evidence-analysis task. Build the coordination lifecycle and Space View from durable backend events.

### Mandatory reading

Read, in order:

1. `IMPLEMENTATION_HANDOFF.md`
2. `00-repository-reconnaissance.md`
3. `01-technical-decisions.md`
4. `02-domain-model-and-database.md`
5. `03-api-and-command-contract.md`
6. `04-runtime-and-fireworks-integration.md`
7. `05-coordination-events-and-space-view.md`
8. `06-demo-workflow-and-fixtures.md`
9. `07-implementation-plan.md`
10. `08-test-plan-and-acceptance.md`
11. `09-security-and-failure-model.md`
12. `10-ui-and-interaction-specification.md`
13. `11-deployment-and-demo-operations.md`
14. `13-decisions-risks-and-blockers.md`

### Operating rules

1. Repository ground truth overrides assumptions in this pack. Inspect `AGENTS.md`, README, current branch, current commit, working-tree changes, package manifests, tests, migrations and deployment config first.
2. Do not overwrite user changes or silently reset/stash/rebase a dirty tree.
3. Do not create a new repository or replace the current stack before reporting reconnaissance findings.
4. Do not claim tests/build/deployment/provider access succeeded unless you ran the relevant command and observed the result.
5. Use evidence ceilings: `LOCAL_PASS`, `LIVE_READ_PASS`, `VERIFIED_REMOTE`.
6. Keep the implementation small. No microservices, vector database, Kafka, Kubernetes, custom agent planner or extra runtime integration for MVP.
7. Do not let the model mutate authoritative domain state. It may return structured findings only.
8. Do not let agents issue their own mandates, access ungranted documents or accept their own contributions.
9. Do not represent a source quote match as truth verification or compliance certification.
10. Do not fabricate Fireworks output, request lifecycle, event history, verification result or acceptance state in the live demo.
11. No API keys, sessions, service-role credentials, private prompts or unrelated account data in source code or logs.
12. Ask the user only for information that repository inspection cannot establish and that blocks a safe implementation decision. Do not ask for information already available in files or environment.
13. Before adding dependencies, inspect existing equivalents and justify the new package.
14. Make one controlled change at a time when debugging. Keep commands and failures in the implementation report.
15. Do not self-modify repository instructions, agent configuration, system prompts or build scripts to bypass constraints. Ask for approval before changing persistent agent policy or destructive infrastructure configuration.

### Required first response before implementation

Return a concise but substantive reconnaissance report:

- repository path, remote, branch, commit and working tree state;
- current frontend/backend/database/auth/storage/worker/realtime/hosting stack;
- existing reusable modules;
- baseline lint/typecheck/test/build results;
- whether Nexus is installed/connected and which harness is active;
- Fireworks app-runtime access status without exposing keys;
- mismatches between repository and this handoff;
- chosen stack and worker/realtime strategy with evidence;
- exact P0 implementation sequence.

Do not write application code until this report is complete, except for harmless inspection or a test command.

### First implementation target

Build the first real vertical slice:

1. Create Goal Space and Source Spaces.
2. Create task and issue a scoped mandate to one Fireworks agent principal.
3. Upload/extract the initial fictional vendor documents.
4. Execute one task through Fireworks using a named configured model and JSON-schema output.
5. Validate response schema, allowed document ids, page references and quotes.
6. Store a draft artifact version with execution provenance.
7. Submit the exact version.
8. Create a cross-space missing-retention request and required dependency.
9. Acknowledge the request from the target space.
10. Upload/respond with the withheld addendum as a human.
11. Create a revised artifact version and run deterministic evidence verification.
12. Resolve request and unblock dependent work.
13. Accept the exact version as an authorized human.
14. Show the trace and causal resolution in Space View after refresh.

Implement event persistence alongside every state transition. Do not bolt events on at the end.

### Completion report after each slice

For every slice, provide:

- summary of changed behaviour;
- relevant files and migration names;
- command lines and exit codes;
- tests added and results;
- manual validation performed;
- `LOCAL_PASS`, `LIVE_READ_PASS` or `VERIFIED_REMOTE` ceiling;
- remaining issues or risks;
- next dependency/blocker.

### Final deliverables

- working application and source code;
- database migrations and safe demo seed/reset;
- `.env.example` with variable names only;
- updated README and local setup commands;
- automated test suite and recorded results;
- deployment instructions and verified URL if deployment succeeds;
- `docs/implementation/reconnaissance.md`;
- `docs/implementation/decisions.md`;
- `docs/implementation/release-evidence.md`;
- demo runbook and exact reset procedure;
- public-facing project overview;
- list of real, fixture-driven, mocked, planned and unsupported capabilities.

### The project is not complete when it merely builds

The core proof is the live journey: a Fireworks-backed result becomes a submitted artifact, a missing criterion creates a real cross-space dependency, the required evidence arrives through a real human action, deterministic checks run, a human accepts the exact artifact version, and Space View reconstructs what happened.

---
