# 11 — Deployment, Release and Demo Operations

## 1. Deployment principle

Deploy the smallest topology that reliably supports the demo. The application, database, private file storage and model worker must all use the same environment and credentials intended for the public demo. Use an archived prior Goal Space and a fresh run-specific Goal Space for repeated demos; do not delete immutable event history to reset the experience. Do not point a public UI at a developer's local worker.

## 2. Pre-deployment checks

- [ ] Repository is public and contains only permitted source/fixtures.
- [ ] Working tree is committed or an exact commit is recorded.
- [ ] No secret appears in git history, `.env`, build output or client bundle.
- [ ] Required environment variable names are documented.
- [ ] Database migrations apply to a clean target environment.
- [ ] Storage bucket is private and tested.
- [ ] Auth callback/origin URLs match deployment domain.
- [ ] Worker/job endpoint is reachable and signed correctly.
- [ ] Fireworks model id is account-accessible.
- [ ] Realtime transport and reconnect catch-up are tested.
- [ ] Rate/upload/timeout limits are set.
- [ ] Health/error logs work without leaking sensitive data.

## 3. Secret configuration

Set secrets through the target hosting provider's secret manager, not as committed files. At minimum:

```text
NEXT_PUBLIC_APP_URL
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
FIREWORKS_API_KEY
FIREWORKS_MODEL
```

Only include optional job-provider, error-reporting or telemetry variables if those services are selected. Confirm server-only secrets are not bundled into browser code.

## 4. Deployment sequence

1. Create/confirm database project and apply migrations.
2. Create private object bucket and verify access restrictions.
3. Configure auth redirect URLs and demo owner/member accounts.
4. Configure Fireworks key and named model in server secrets.
5. Configure durable worker/job execution if applicable.
6. Deploy application and worker.
7. Run health check and a minimal authenticated read.
8. Upload one small fixture document and validate storage/extraction.
9. Run one real Fireworks execution.
10. Run coordination request and acceptance path remotely.
11. Test live event delivery and reconnect after page refresh.
12. Reset the demo into its initial state.

## 5. Health endpoints

If adding health routes, keep them minimal:

- `/api/health`: app process/build status only; no secret details.
- protected diagnostic endpoint: database connectivity, worker heartbeat and provider configuration status without returning key values.

A public health response must not reveal database host, secret names beyond useful generic status, provider request contents or stack traces.

## 6. Demo environment behaviour

- Clearly label the case and documents as fictional.
- Start from the initial state with the retention addendum withheld.
- Use a dedicated demo Goal Space and demo data only.
- Do not use a public shared owner account if it exposes unrelated projects.
- Provide a safe reset procedure and confirm reset before recording.
- Disable destructive reset in production-like environments unless explicitly guarded.
- Keep a fallback recorded run only as backup evidence; the primary demo must still show the real application run.

## 7. Demo runbook

Before recording:

1. Open the deployed URL in a clean browser profile.
2. Authenticate as the demo owner.
3. Confirm the initial Goal Space is active and the addendum is not uploaded.
4. Confirm all required Source Spaces and tasks are present.
5. Check that Fireworks configured model is available.
6. Check the worker queue is idle/healthy.
7. Clear any prior demo run by the scoped reset script.
8. Check browser notifications, API error panel and network connection.
9. Confirm no secrets, personal account data or unrelated dashboards are visible.

During the video:

- explain the intended user and the coordination problem;
- create or edit a real input;
- run the actual Fireworks-backed task;
- show the generated structured output and source links;
- create and acknowledge the cross-space request;
- show the dependency block in Space View;
- upload the missing addendum;
- run the revised task and deterministic check;
- accept the exact artifact version as a human;
- show the trace and final dossier;
- explain how Nexus was used to build the application;
- disclose limitations: one provider adapter, fictional vendor data, structural evidence verification, human final decision.

## 8. Buildathon submission checklist

Verify current rules at https://ultra-fast-buildathon.fireworks.ai/rules immediately before submission.

The currently published rules require:

- project overview describing user, problem and approach;
- public GitHub repository;
- demo video on HackerSquad showing real input and running result;
- a human speaker. AI-generated voiceover is prohibited;
- list of all builders, selected track, coding agent and Nexus model option;
- redacted Nexus dashboard usage proof from each builder's registered account, with required model/usage/savings details and a short account-to-project explanation;
- public links accessible to judges;
- a timestamped copy of the exact submitted version.

Each builder must register individually and receive approval. Buildathon rules require building from an eligible location where Nexus and the selected model are permitted. Do not infer eligibility from the country being omitted from an exclusions list; use the organizer's approved registration and current eligibility notice.

## 9. Post-deployment verification record

Create `docs/implementation/release-evidence.md`:

```markdown
# Release Evidence
- Commit:
- Deployment URL:
- Deployed at:
- Database migration revision:
- Worker version/commit:
- Fireworks model id:
- Nexus coding harness and mode:

## Checks
| Check | Result | Evidence | Ceiling |
| App URL opens | | | VERIFIED_REMOTE / ... |
| Auth works | | | |
| Database read/write | | | |
| Private upload | | | |
| Page extraction | | | |
| Live Fireworks call | | | |
| Request lifecycle | | | |
| Evidence check | | | |
| Human acceptance | | | |
| Space View reconnect | | | |

## Known limitations

## Submission snapshot
- Git commit:
- Archive hash:
- Demo video link:
- Nexus proof stored privately at:
```

## 10. Incident/recovery notes

- If Fireworks is unavailable, do not silently switch to fixture output. Show a clear error or use a separately labelled local mock mode for development only.
- If the live stream disconnects, reload/catch up from the durable event cursor.
- If a worker retries, inspect execution attempt ids before creating another artifact version.
- If the demo database becomes inconsistent, use the scoped reset procedure and record the reset. Do not manually delete arbitrary rows in the production database.
