# 06 — Demo Workflow, Data Fixtures and Proof Story

## 1. Demonstration objective

Show that a team can distribute one consequential decision across independent human/agent workstreams, detect and resolve a real coordination dependency, inspect the causal chain and produce an accepted evidence-backed contribution.

The scenario is fictional. It demonstrates workflow and evidence handling, not a real vendor certification, legal opinion or security audit.

## 2. Fictional case

**Goal:** Evaluate Northstar Data Systems as a potential data-processing vendor for a fictional business use.

**Definition of done:** Produce a decision dossier that:

- addresses each mandatory criterion;
- identifies supported, missing and conflicting evidence separately;
- links every supported factual finding to a document, page and excerpt;
- records the exact artifact versions reviewed;
- lists unresolved questions and limitations;
- receives an explicit human decision.

## 3. Source Spaces

| Source Space | Responsibility | Principal configuration |
|---|---|---|
| Requirements | Define the criteria and what evidence is required | Human owner/lead |
| Due Diligence | Extract vendor facts and source evidence from the supplied packet | Fireworks agent + human contributor |
| Security and Privacy Review | Assess assigned security/privacy criteria and request missing evidence | Fireworks agent + human reviewer |
| Commercial Review | Assess commercial and service terms | Fireworks agent or human contributor |
| Decision Dossier | Assemble accepted work and record unresolved items for the owner | Human owner + synthesis assistance if needed |

The MVP may implement four spaces rather than five if that keeps the vertical slice smaller. Do not collapse the separation between the requesting review space and the responding research space; the cross-space handoff is the key demonstration.

## 4. Mandatory criteria

Use stable criterion ids and a versioned rubric:

| Criterion id | Criterion | Required evidence | Initial state |
|---|---|---|---|
| `retention_deletion` | Retention period and post-termination deletion | Exact contractual or vendor document section | Missing initially |
| `subprocessors` | Subprocessor disclosure and change notification | List and relevant notice terms | Supplied |
| `data_residency` | Documented storage/processing region | Explicit statement in supplied packet | Supplied or explicitly missing |
| `incident_notice` | Incident notification commitment | Exact notice period/contract clause | Supplied |
| `security_assurance` | Available independent security assurance | Actual report/attestation scope and date | Supplied as a limited fictional summary |

Make it obvious in the interface that these are evaluation criteria, not automatic certifications.

## 5. Fixture document set

Create fictional documents with consistent names, dates and document identifiers. Keep the source files in a `demo-fixtures/` folder and include an explicit notice on each file: `FICTIONAL DEMONSTRATION MATERIAL — NOT A REAL VENDOR DOCUMENT`.

Initial packet:

1. `northstar-company-overview.pdf` — company and service description.
2. `northstar-subprocessor-register.pdf` — fictional subprocessor list and version date.
3. `northstar-security-summary.pdf` — deliberately limited evidence summary; do not fabricate a real certification logo or claim.
4. `northstar-service-terms.pdf` — availability, incident notice and commercial terms.

Withheld until requested:

5. `northstar-data-retention-addendum.pdf` — includes a clear fictional retention/deletion statement and page anchor.

The withheld addendum must not already be present in the Goal Space's initial context or visible to the Due Diligence agent. It is supplied by a human only after the cross-space request is opened. This makes the handoff real rather than theatrical.

If the sample documents are generated as text/PDF, keep the exact source Markdown/HTML as reproducible fixture inputs. Ensure the PDFs have extractable text and stable page numbers. Do not use OCR for the first version.

## 6. The live run

### Step 1: Create/activate the Goal Space

The owner creates the objective and criteria. The goal activation event is real and persisted.

### Step 2: Provision Source Spaces

Create the required workstreams, memberships, mandates and tasks. Show the boundaries and responsibilities. Agent mandate denies acceptance, mandate issuing and goal closure.

### Step 3: Upload initial packet

Upload only documents 1–4. The application computes hashes, stores private objects and extracts page text.

### Step 4: Execute Due Diligence analysis

Start a task through the actual application. The worker calls Fireworks with the configured model and JSON schema. Store:

- execution id and status;
- actual provider model and provider request id;
- token usage if returned;
- a concise summary;
- criterion-level findings;
- page-anchored candidate evidence;
- limitations.

The response is a draft artifact, not a verified or accepted result.

### Step 5: Submit for review

An authorized contributor submits the exact artifact version. It becomes immutable and enters review.

### Step 6: Create the coordination request

Security and Privacy Review identifies that the retention/deletion criterion lacks evidence and creates `input_required` to Due Diligence. Link the request to the review task, criterion and artifact version. Create a required dependency. The dependent task becomes blocked.

### Step 7: Acknowledge

The target space or assigned recipient acknowledges. Space View shows the request state transition. Acknowledgement does not resolve the dependency.

### Step 8: Human supplies withheld addendum

The human uploads `northstar-data-retention-addendum.pdf` and responds to the request with the document reference. The request stays open or in progress until the requester reviews and resolves it.

### Step 9: Produce a revised evidence artifact

The Due Diligence agent analyses the new page text. It creates a new artifact version, not an edit to the submitted version. Deterministic validation checks the quote, page and criterion id.

### Step 10: Resolve and unblock

Security Review checks the response and explicitly resolves the request. The backend satisfies the corresponding dependency and updates dependent task readiness. The event chain is visible.

### Step 11: Verify and accept

Run the versioned evidence-completeness check. An authorized human inspects the actual source page and accepts the exact version or requests revision. Space View points to the same version id.

### Step 12: Assemble the outcome

Show a decision dossier with supported criteria, missing/conflicting criteria, source links, verification results, limitations and the human decision. Do not show a blanket `approved` status unless the human made that decision.

## 7. What the judges must see

1. A real user-created goal/criterion or real user action.
2. Actual independent Source Spaces.
3. Actual Fireworks execution, not a canned model response.
4. A request created in one space and received in another.
5. A required dependency becoming blocked.
6. A real human-supplied missing document.
7. A new artifact version and source evidence.
8. A deterministic check running on stored evidence.
9. A human acceptance action.
10. Space View tracing the causal chain and showing resolution.
11. A short explanation of how Nexus was used during development.

## 8. Data authenticity rules

Allowed as fixture data:

- fictional company identity and documents;
- initial Goal Space, Source Spaces, criterion rubric and tasks;
- demo account memberships where appropriate.

Must be real during the run:

- Fireworks request and response;
- execution record and provider metadata;
- coordination request and lifecycle transitions;
- human upload of the withheld addendum;
- new artifact version;
- source quote validation;
- verification result;
- acceptance decision;
- resulting Space View trace.

Never seed the final accepted state or fabricate events that the application did not execute.

## 9. Reset procedure

Provide a protected `Reset demo` operation or a documented seed/reset script that:

1. checks the current environment is explicitly `DEMO`;
2. archives the previous demo Goal Space instead of deleting its immutable event history;
3. creates a fresh run-specific Goal Space and its Source Spaces;
4. uploads only the initial four documents;
5. does not add the withheld addendum or final results;
6. records the reset timestamp and actor.

Do not truncate the event ledger or delete submitted artifacts to reset a run. Keep previous runs archived or use a separately isolated disposable demo database. Never expose a production-wide truncate command in the user interface.
