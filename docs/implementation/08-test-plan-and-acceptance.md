# 08 — Test Plan and Acceptance Criteria

## 1. Test philosophy

Test the product's invariants, not only whether the UI renders. A green build does not prove that the correct actor can perform the correct operation on the correct artifact version.

Use the repository's existing tools. If none exist in a TypeScript application, a reasonable starting point is Vitest for unit/integration and Playwright for browser end-to-end tests. Do not migrate a working test suite.

## 2. Required evidence levels

- `LOCAL_PASS`: tests and manual workflow passed against local app/services only.
- `LIVE_READ_PASS`: configured live database/provider/storage read or smoke operation passed.
- `VERIFIED_REMOTE`: deployed public URL was opened and the advertised end-to-end path was exercised remotely.

A deployment command returning success is not `VERIFIED_REMOTE`. An HTTP 200 on the homepage is not proof that the workflow works.

## 3. Domain unit tests

### Authorization and mandates

- human owner can create a Goal Space in their organization;
- non-member cannot read private Goal/Source Space content;
- a principal in Source Space A cannot read Source Space B's unpublished draft by default;
- agent with `task.execute` can execute an assigned scoped task;
- agent without `artifact.submit` cannot submit;
- agent cannot issue/revoke a mandate, grant memberships, accept, integrate or close the goal unless explicitly and safely delegated (default deny);
- expired/revoked mandate blocks a new execution;
- mandate scoped to task A cannot be used for task B;
- model requested outside allowlist is rejected.

### State transitions

- open request can be acknowledged by authorized recipient;
- duplicate acknowledgement is idempotent;
- notification delivery/read does not change request state;
- requester cannot mark the request resolved without required response/authority;
- required pending dependency blocks dependent task;
- acknowledgement does not unblock it;
- valid resolution satisfies dependency and unblocks task;
- waiver requires authorized actor and non-empty reason;
- dependency cycle creation is rejected;
- submitted artifact version content cannot be changed;
- new draft version does not overwrite historic version;
- verification cannot refer to an artifact version from another goal;
- acceptance cannot target a draft or superseded version;
- acceptance must reference an authorized reviewer and current criteria revision.

### Evidence checker

- valid document id, page and quote pass structural check;
- unknown document id fails;
- document from another Goal Space fails;
- non-existent page fails;
- altered/fabricated quote fails;
- unknown criterion id fails;
- `supported` without evidence fails;
- `missing` remains a visible gap, not an automatic pass;
- duplicate evidence records are deduplicated where identity matches;
- a quote match is not reported as proof of truth.

## 4. Database integration tests

- migrations apply to a clean database;
- foreign keys and check constraints reject invalid values;
- a domain command commits current state + event + outbox atomically;
- if event insert fails, domain mutation rolls back;
- events cannot be updated/deleted through application DB role;
- immutable artifact content/provenance cannot change after submission;
- idempotency key replay returns the original response;
- same idempotency key with a different request hash returns conflict;
- event cursor ordering is stable;
- tenant and Source Space boundaries are enforced.

If RLS is enabled with no client policies, confirm browser/anon requests cannot access tables directly. Confirm the server still performs domain authorization before using a privileged database client.

## 5. Runtime adapter tests

Use a mocked Fireworks client for deterministic test coverage, and one separate live smoke test.

Mock tests:

- sends configured model id;
- never sends service-role/database credentials;
- only includes authorized document page text;
- uses the expected JSON schema response format;
- malformed JSON is rejected;
- schema-invalid output is rejected;
- unknown document/page/criterion references are rejected;
- truncated output/`finish_reason=length` is rejected;
- transient failure retries within configured bound;
- non-retryable 4xx does not loop;
- retry does not duplicate artifact versions;
- token usage and provider request metadata are recorded if present;
- execution timeout/failure is visible and does not become completed.

Live smoke test:

- call one named Fireworks model from a server-only execution path;
- verify output, provider model id and request metadata;
- keep key and prompt out of logs;
- label test `LIVE_READ_PASS`, not `VERIFIED_REMOTE` unless run against the deployed app.

## 6. Event and Space View tests

- every relevant mutation creates one durable event;
- the event has actor, goal, aggregate, event type and timestamp;
- cross-space request trace includes requester and target spaces;
- causation ids reference existing event where applicable;
- event payload has no credential or private reasoning fields;
- duplicate publish is deduplicated by event id;
- event query after cursor returns a complete ordered page;
- reconnect after missing client events recovers persisted events;
- private events are excluded from unauthorized participants;
- trace displays linked objects and exact artifact version ids;
- dependency diagnostic points to evidence events that caused the block.

## 7. Browser end-to-end acceptance journey

A Playwright test or documented manual equivalent must execute:

1. Sign in as the demo owner.
2. Create/activate the vendor-evaluation Goal Space.
3. Create Due Diligence and Security Review Source Spaces.
4. Confirm the Fireworks agent has a mandate that cannot accept its own work.
5. Upload initial fictional packet and wait for extraction complete.
6. Start actual or mocked-in-test execution; assert execution state transition and artifact creation.
7. Submit the exact artifact version.
8. As Security Review, create a missing-retention request linked to the artifact and review task.
9. Verify the review task is blocked.
10. Acknowledge request; verify still blocked.
11. Upload withheld addendum and respond.
12. Produce a revised version; validate source quote and page.
13. Resolve request; verify dependent task unblocks.
14. Run deterministic verification.
15. Accept as authorized human; verify accepted version id matches verification version id.
16. Open Space View and confirm the trace, event sequence, dependency resolution and accepted contribution.
17. Reload the browser and confirm state remains.
18. Attempt unauthorized action and assert denial.

In CI, use a deterministic mock for the model call. Record a separate live end-to-end run with the real provider for the final evidence.

## 8. Buildathon demo acceptance checklist

- [ ] User can create or materially modify the goal with real input.
- [ ] The app uses a genuine model call during the run.
- [ ] The model call has output schema validation.
- [ ] The app has at least two distinct Source Spaces.
- [ ] A real coordination request crosses between them.
- [ ] A real dependency blocks downstream work.
- [ ] A human supplies missing information.
- [ ] A revised artifact version is produced and stored.
- [ ] Deterministic verification is run and its scope is explained.
- [ ] Human acceptance is recorded.
- [ ] Space View shows the cause and resolution.
- [ ] State survives a refresh.
- [ ] Public deployment is accessible to judges.
- [ ] Public repository contains no secrets.
- [ ] Nexus usage is genuine and privately evidenced.
- [ ] Demo video includes a human speaker and real on-screen run.

## 9. Performance and resilience checks

MVP expectations:

- UI should show queued/running states instead of hanging without explanation.
- Upload size and page count are bounded.
- Model input/output limits are configured.
- Event history queries are paginated/cursor-based.
- Repeated browser subscriptions do not duplicate timeline entries.
- Failed provider calls remain visible and retryable under policy.
- The final dossier remains available if live telemetry disconnects.

Do not invent numerical latency or throughput targets without measurement. Record actual demo measurements if useful.

## 10. Release gate

The application is not ready for submission until P0 checks pass, one full real demo run is recorded, deployment is tested from a clean browser session, and every claim in the project overview is supported by a reproducible path.
