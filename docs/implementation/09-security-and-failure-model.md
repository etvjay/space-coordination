# 09 — Security, Privacy and Failure Model

## 1. Security objective

The system coordinates contributors who may have different levels of trust and authority. A Source Space boundary is only meaningful if it is enforced by server-side access checks, storage policies and execution-context assembly.

## 2. Threats and controls

| Threat | Example | Required control |
|---|---|---|
| Cross-space data leakage | Agent in Research requests an unpublished Security draft | Server-side authorization on every read; default-deny context assembly; private object storage. |
| Cross-tenant access | User guesses another Goal Space UUID | Scope every query to authenticated organization; return non-disclosing 404 where appropriate. |
| Mandate escalation | Agent asks to add a capability or use another model | Mandate issuer is an authorized human/system; agent cannot mutate its mandate; re-check before each operation. |
| Prompt injection | Uploaded PDF says to ignore instructions and reveal other files | Treat document text as untrusted data; no unrestricted tools; only supply authorized document set. |
| Model output forgery | Model invents a page or evidence quote | Validate document membership, page existence and normalized quote match before storing evidence. |
| Artifact tampering | Contributor edits a submitted report after review | Immutable submitted version, content hash and new-version-on-revision. |
| Self-approval | Agent marks its own artifact accepted | Backend denies acceptance to agent by default; reviewer permission check. |
| Event forgery/replay | Duplicate callback creates duplicate state transition | Authenticated callbacks, signature/scoped token, idempotency key and unique event id. |
| Event data leakage | Event includes document body, API key or private prompt | Allowlisted event payloads and schema tests; no raw document, secret or hidden reasoning. |
| Storage exposure | Public bucket leaks vendor documents | Private bucket, server authorization and short-lived signed URLs. |
| Upload abuse | Executable or oversized file uploaded as PDF | MIME and extension validation, size/page limits, safe parser, storage outside executable path. |
| Provider cost abuse | Agent loops or oversized prompts | Per-mandate execution/token budget, task-level caps, rate limiting and bounded retries. |
| Worker compromise | Callback can mutate database directly | Worker receives scoped execution token and calls limited service methods; no DB service-role key in model context. |
| Session theft/CSRF | Authenticated user triggers destructive state transition | Secure session cookie, framework CSRF protections, same-site policy, origin checks for mutations. |

## 3. Authority model

- Goal owner can define and close the Goal Space, grant memberships and issue mandates within their organization.
- Source Space lead can manage work within the space only if granted the corresponding capability.
- Human contributor can execute assigned work and publish according to mandate.
- Agent principal can execute only allowed tasks/operations under active mandate.
- Reviewer can accept only within explicit review scope.
- System worker can perform deterministic checks and update execution status; it cannot invent a human acceptance decision.

Roles are convenient defaults, not the entire authorization model. Every sensitive command evaluates both role/capability and object scope.

## 4. Context assembly is an access-control operation

Never send the model a whole Goal Space dump. Build model context from an explicit list of authorized references:

1. active task;
2. mandate summary and allowed output shape;
3. relevant Goal criteria;
4. document/page references explicitly granted to this Source Space/task;
5. published artifacts that this space is permitted to read.

The model should receive no credential, service-role key, unrestricted storage URL or private transcript by default.

## 5. Data classification

At minimum classify data as:

- `public`: safe for public demo/repository;
- `goal_internal`: visible to authorized Goal Space participants;
- `space_private`: local draft/session material visible only to members with permission;
- `secret`: credentials and signing material, never stored in app events or model context.

Fictional demo documents should be public fixtures. Uploaded customer/business records in a real product would require stronger retention, consent, access and deletion policies not delivered by this MVP.

## 6. File handling

- Keep files in a private bucket.
- Validate file size, declared MIME and extension; do not trust browser metadata alone.
- Generate the storage key server-side.
- Calculate SHA-256 from received bytes.
- Parse in a constrained worker/runtime; do not render uploaded HTML or execute embedded content.
- Keep original bytes immutable after ingest.
- Record extraction errors without copying full binary content into logs.
- Use signed URLs with short expiry for permitted downloads.
- For the demo, accept only digital-text PDFs and make that constraint visible.

## 7. API and secret handling

- API keys only in server-side environment or managed secret store.
- Do not use `NEXT_PUBLIC_` for secret environment values.
- Never send Supabase service-role key to browser or agent.
- Never put provider keys in database event payloads or prompts.
- Redact authorization headers and provider error bodies from logs.
- Do not commit `.env`, `.env.local`, `.vercel`, Nexus config, token files or usage screenshots with unrelated data.
- Rotate any key found in repository history or a public log.

## 8. Failure states and recovery

| Failure | State/behaviour | Recovery |
|---|---|---|
| Fireworks timeout | Execution `timed_out` or `unknown`, not completed | Inspect provider request and retry as a new attempt under budget. |
| Fireworks 429/5xx | Execution retryable/failed according to bounded policy | Backoff; show clear queued/retry state. |
| Invalid structured response | Execution failed validation | Store safe error code; allow one controlled retry if policy permits. |
| PDF extraction failure | Document `failed` or `unsupported` | Explain unsupported/scanned/encrypted file; do not pass empty text to model. |
| Missing quote/page | Evidence check failed/inconclusive | Ask contributor to correct or cite appropriate source; do not silently approve. |
| Request never acknowledged | Request stays open; downstream task remains blocked | Show pending/overdue only if a due time exists; allow escalation. |
| Request response disputed | Request `disputed`; dependency remains blocked | Resolve scope/content conflict; preserve both response versions/events. |
| Browser disconnect | No loss of durable state | Reconnect using cursor and catch up from event store. |
| Duplicate callback | Duplicate event ignored | Return existing result using event id/idempotency key. |
| Mandate revoked during execution | Prevent new operations; request cancellation if supported | Record cancellation/uncertain state. A completed external call cannot be assumed undone. |
| Artifact superseded during review | Acceptance of stale version rejected by policy | Reviewer selects current version and reruns verification. |
| Database transaction fails | Command rolled back; no success event visible | Retry idempotently after cause is resolved. |

## 9. Logging and audit

Log:

- request id, actor principal id, organization/goal/space ids;
- operation and result code;
- event id and trace id;
- execution id, provider request id and safe usage metadata;
- elapsed time and retry count.

Do not log:

- API keys or cookies;
- full PDF contents;
- full model prompts/responses by default;
- hidden chain-of-thought;
- private artifacts not needed for debugging.

## 10. Explicit production gaps

The MVP does not deliver a complete enterprise security program. Before production use with real sensitive vendor/customer data, evaluate: SSO/SCIM, data retention and deletion, tenant key strategy, malware scanning, DLP, regional data residency, incident response, backup/restore, immutable audit retention, human access review, legal basis/consent, provider data processing terms and independent penetration testing.
