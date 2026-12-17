# 07 — Implementation Plan and Work Breakdown

## 1. Delivery principle

Build one complete, inspectable vertical slice before adding breadth. The event ledger and authorization boundary are foundational because every later capability depends on them. Avoid building all UI screens with fake data first.

## 2. Priority definitions

- **P0:** Required for the working demo and core product proof.
- **P1:** Important polish or resilience if P0 is already passing.
- **LATER:** Not required for the buildathon.

## 3. Phase 0 — Reconnaissance and baseline (P0)

- [ ] Locate intended repository and record remote/branch/commit.
- [ ] Read all project instructions and current architecture documentation.
- [ ] Record working-tree state and protect user changes.
- [ ] Run existing lint, typecheck, unit tests and build.
- [ ] Inspect current auth, database, storage, worker, realtime and deployment.
- [ ] Confirm Nexus CLI connected to the chosen coding harness.
- [ ] Confirm Fireworks account/model access without exposing secrets.
- [ ] Write `docs/implementation/reconnaissance.md` and `decisions.md`.

**Exit:** The implementing agent can explain exactly what will be reused and what must be added.

## 4. Phase 1 — Domain foundation (P0)

- [ ] Add migrations for organizations/tenant, principals, Goal Spaces, Source Spaces, memberships and mandates.
- [ ] Add tasks, dependencies, coordination requests and responses.
- [ ] Add domain event and outbox persistence.
- [ ] Add storage document metadata, artifacts, versions, evidence, verification and acceptance tables.
- [ ] Add foreign keys, check constraints, indexes and immutable-history protections.
- [ ] Generate/update database types if the repository uses generated types.
- [ ] Add a safe fictional fixture seed and scoped reset.

**Exit:** Migrations apply cleanly on an empty local database and can be reapplied/recovered using the repository's standard workflow. Database constraints reject invalid values.

## 5. Phase 2 — Authentication and authorization (P0)

- [ ] Resolve signed-in human to internal principal and tenant.
- [ ] Build one central authorization service.
- [ ] Implement `goal.create/read/activate`, `space.create/read`, `membership.grant`, `mandate.issue/revoke` and task capabilities.
- [ ] Enforce access at API/service boundary on every object read/write.
- [ ] Agent principals cannot sign in as humans.
- [ ] Mandates are evaluated before every execution and side-effectful operation.
- [ ] Add negative authorization tests for cross-tenant and cross-space reads.

**Exit:** Unauthorized access is rejected by backend tests, not merely hidden in the UI.

## 6. Phase 3 — Goal and Source Space workflows (P0)

- [ ] Create/edit/activate Goal Space and criteria.
- [ ] Create Source Spaces with responsibility statements and context policies.
- [ ] Add members and assign leads.
- [ ] Issue a mandate to the Fireworks agent principal.
- [ ] Create tasks and explicit required dependencies.
- [ ] Render Goal Space overview and Source Space detail.

**Exit:** A user can create and inspect a Goal Space with distinct workstreams and tasks. Source Spaces do not gain unrestricted access to one another's drafts.

## 7. Phase 4 — Coordination and dependency lifecycle (P0)

- [ ] Create typed cross-space request.
- [ ] Validate requester and target spaces belong to same Goal Space.
- [ ] Link request to task, criterion and relevant artifact version.
- [ ] Add acknowledge, in-progress, respond, resolve, decline and cancel commands as needed.
- [ ] Create dependency atomically with request when requested.
- [ ] Block dependent task while required dependency is pending/failed.
- [ ] Resolve dependency only after authorized request resolution or explicit waiver.
- [ ] Record event for each state transition.
- [ ] Add idempotency tests for duplicate requests/acknowledgements/responses/resolutions.

**Exit:** The full request lifecycle works across two Source Spaces and survives page reload.

## 8. Phase 5 — Document and artifact lifecycle (P0)

- [ ] Upload PDF into private object storage.
- [ ] Validate MIME, extension, size and tenant/Goal Space permission.
- [ ] Compute SHA-256 server-side.
- [ ] Extract digital PDF page text and store one-based page records.
- [ ] Create draft artifact and immutable artifact version.
- [ ] Submit exact version and move into review.
- [ ] Prevent content/provenance edits after submission.
- [ ] Link evidence to criterion, document, page and quote.

**Exit:** A reviewer can inspect a stored artifact version and open its source document/page.

## 9. Phase 6 — Fireworks execution adapter (P0)

- [ ] Add `RuntimeAdapter` interface and `FireworksAdapter` implementation.
- [ ] Add server-only Fireworks client and environment validation.
- [ ] Confirm a named model available to the account.
- [ ] Create an execution row before dispatch.
- [ ] Revalidate mandate/context/model before the model call.
- [ ] Call Fireworks chat completions with JSON Schema output.
- [ ] Validate response with application schema.
- [ ] Validate criterion ids, document ids, page numbers and source quotations.
- [ ] Persist draft artifact version, usage and safe provider metadata.
- [ ] Record success/failure/timeout and trace id.
- [ ] Add bounded retry and no-duplicate behavior.

**Exit:** A real user-triggered model call creates an inspectable draft artifact; invalid or fabricated references fail validation.

## 10. Phase 7 — Verification and acceptance (P0)

- [ ] Implement versioned evidence completeness check set.
- [ ] Run checks on an exact submitted artifact version.
- [ ] Return `passed`, `failed`, `inconclusive` or `error` with criterion-level findings.
- [ ] Require authorized reviewer for acceptance.
- [ ] Ensure acceptance references exact artifact version, criteria revision and verification run.
- [ ] Add rejected/revision-requested paths.
- [ ] Assemble final dossier only from accepted versions plus explicit unresolved criteria.

**Exit:** Model cannot accept itself; backend prevents acceptance of a non-submitted or invalid version.

## 11. Phase 8 — Space View (P0)

- [ ] Write an event helper that persists event + outbox with every key domain mutation.
- [ ] Implement goal topology query.
- [ ] Implement event cursor query and trace reconstruction.
- [ ] Build topology, trace timeline and blocker/health surfaces.
- [ ] Add live delivery with cursor-based reconnect/catch-up.
- [ ] Add causal diagnosis rule for required blocked dependency.
- [ ] Ensure event visibility respects memberships and published-content permissions.

**Exit:** The demo request appears in Space View; the dependency blocks/unblocks the correct task; refresh does not lose or duplicate the trace.

## 12. Phase 9 — Deployment and demonstration (P0)

- [ ] Configure production secrets without committing them.
- [ ] Apply migrations in the target environment.
- [ ] Deploy app and worker/job handler.
- [ ] Verify public URL, auth, upload/storage, Fireworks call, realtime and acceptance path.
- [ ] Run a fresh demo reset and end-to-end scenario.
- [ ] Record actual demo video with human speaker.
- [ ] Publish public GitHub repository.
- [ ] Prepare project overview and feature limitations.
- [ ] Capture redacted Nexus usage proof for each registered builder.
- [ ] Save timestamped copy of submitted revision and test links as a judge.

**Exit:** `VERIFIED_REMOTE` for the advertised demo path; public links open; submission package is complete.

## 13. P1 work only after P0

- Visual design polish and responsive refinement.
- More detailed trace inspection filters.
- Better file preview and evidence navigation.
- Multiple review rounds and revision comparison.
- Export dossier as PDF.
- Observability export to an external OTel collector.
- More comprehensive organization/team administration.

## 14. LATER

- A2A adapter and agent discovery.
- Factory, LangGraph or other external runtime adapters.
- Multi-level Source Space delegation beyond one child level.
- Dynamic contributor recruitment.
- Scheduling/optimization engine.
- MCP server exposing Goal/Source Space operations.
- Public protocol governance/versioning.
- Cross-organization collaboration.
- Enterprise SSO, SCIM and advanced audit retention.
- General analytics or productivity scoring.

## 15. Dependency order

```text
Reconnaissance
  ↓
Database + authorization + event writer
  ↓
Goal/Source Spaces + tasks
  ↓
Coordination requests + dependencies
  ↓
Documents + artifact versioning
  ↓
Fireworks execution
  ↓
Evidence validation + human acceptance
  ↓
Space View projections + live updates
  ↓
Deployment + end-to-end proof
```

Implement event writes as each command is added. Do not postpone event instrumentation until after the app is built.

## 16. Scope cut rule

If the build window gets tight, cut in this order:

1. Advanced metric charts.
2. Multi-level child-space delegation UI.
3. PDF export.
4. Extra agent roles.
5. Advanced styling and animation.

Do not cut:

- actual Fireworks call;
- real cross-space request/acknowledgement/response;
- actual dependency state transition;
- exact artifact version and evidence validation;
- human acceptance;
- durable event record;
- truthful public demo.
