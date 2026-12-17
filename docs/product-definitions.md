# Product Definitions — Frozen Hierarchy

**Status:** Adopted 17 Dec 2026 (owner). Single source of truth for README, video, submission
copy and implementation acceptance. The MVP demonstration definition is the acceptance boundary
for the buildathon implementation: the build is done when it is demonstrably true, and not before.

## 1. Hierarchy

| Layer | Definition |
|---|---|
| Product category | Human-agent coordination and outcome assurance |
| Product | SpaceCoord (working name) |
| Core abstraction | Goal Space |
| Work abstraction | Mandated Source Space |
| Participants | Human and AI principals |
| Coordination mechanism | Requests, delegation and dependencies |
| Contribution mechanism | Versioned artifacts and source-anchored evidence |
| Assurance mechanism | Verification, review and acceptance |
| Observability | Space View |
| Initial application | Vendor evaluation |
| Initial demonstration | Four parallel human-agent workstreams (demo choice, not a product limit) |

## 2. Product definition (survives changes in use cases, industries, runtimes, interfaces)

SpaceCoord is a coordination and assurance system for collaborative human-agent work.

It enables teams to distribute complex objectives across independently governed Source Spaces,
coordinate contributors through explicit mandates, requests and dependencies, and assemble
versioned, evidence-backed contributions into verifiable outcomes.

Space View provides live visibility into execution, coordination, dependencies and outcome health.

## 3. Initial product use case

SpaceCoord helps project owners coordinate parallel human and AI workstreams during complex vendor
evaluations. Each workstream operates within a bounded, mandated Source Space, while contributions
retain exact artifact versions and source-anchored evidence. Owners can inspect dependencies,
resolve coordination failures and make accountable acceptance decisions through a shared Space View.

Vendor evaluation is the first application, not the product's domain. The same architecture is
intended to support business operations (procurement, due diligence, compliance, approvals),
software delivery, research, and professional services without redesigning the Source Space,
coordination, contribution or verification primitives. That portability is an architectural
intent to be demonstrated, not a claim of shipped integrations.

## 4. MVP demonstration definition (acceptance boundary)

SpaceCoord enables a project owner to coordinate four parallel human-agent workstreams evaluating
a vendor through bounded, mandated Source Spaces. Each acceptance decision is traceable to an
exact artifact version and supporting, source-anchored evidence.

Space View displays live acknowledgement latency, blocked duration and evidence completeness,
allowing the owner to identify coordination failures and establish whether the evaluation is
ready for acceptance.

The number of Source Spaces is not a product property. The architecture supports any number the
goal requires; the demonstration uses four to five (see docs/implementation/06-demo-workflow).

## 5. Source-anchored evidence

Evidence references are anchored to the source they cite, and the anchor type depends on the
artifact being contributed:

| Source type | Anchor fields |
|---|---|
| Documents | document id, page, quoted passage, locator |
| Code | repository, commit, file, line range |
| Spreadsheets | sheet, cell range, formula |
| APIs | endpoint, request/response, execution identifier |
| Datasets | dataset version, row, field |
| Tests | test suite, execution id, result |

Page anchoring is the document implementation of source-anchored evidence and is the only anchor
type implemented in the MVP (`evidence_type = 'document_quote'` in the schema, which already
carries `evidence_type`, `locator` and `check_reference` for the other anchor types). Unimplemented
anchor types are future capability, labelled as such, never implied.

A valid anchor proves the referenced material occurs in the cited source at the cited position.
It does not prove the source is true, authentic, current, or correctly interpreted.

## 6. Metrics (measured in Space View, definitions frozen before build)

| Metric | Measurement | Reveals |
|---|---|---|
| Acknowledgement latency | Request creation → first valid acknowledgement | Responsiveness between workstreams |
| Blocked duration | Time a task remains blocked by an unresolved dependency | Coordination bottlenecks |
| Evidence completeness | Required criteria with valid mapped evidence ÷ total required criteria | Readiness for evaluation |

Each metric displays with its denominator, sample size and freshness. No aggregate health score
in the MVP.

**Evidence completeness is not evidence correctness.** Three distinct levels:

- **Evidence coverage** — is every requirement supported? (deterministic, MVP)
- **Evidence validation** — does the evidence actually support the claim? (deterministic structural
  checks + human contextual judgment, MVP: structural only)
- **Acceptance** — has an authorized reviewer approved the contribution? (human-owned, MVP)

## 7. What this document forbids

- Binding the product definition to vendor evaluation, document evidence, or a fixed space count.
- Presenting demo choices (four spaces, fictional vendor, document anchors) as product constraints.
- Promoting any MVP detail into a permanent specification without a new decision record.
