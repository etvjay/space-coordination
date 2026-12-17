# Space Coordination (working name)

A coordination and assurance layer for work performed by multiple humans and AI agents across
independent workspaces and execution systems. It makes responsibility, handoffs, dependencies,
evidence and acceptance inspectable against a shared outcome.

> **Status: building.** Fireworks Ultra-fast Buildathon entry (Dec 14–20, 2026).
> Nothing on this repository is a finished capability until `docs/implementation/release-evidence.md`
> says so. Capabilities not demonstrated by a working run are labelled planned, mocked or unavailable.

## The problem

When an outcome depends on several people and AI systems, the hard part is not generating the work,
it is answering: who owns each deliverable, whether a handoff was received and resolved, whether a
"complete" task has an artifact with evidence, who accepted exactly what, and why the combined
result should be trusted. Task boards, agent traces and chat threads each hold fragments; the
coordination chain between them is reconstructed by hand.

## Definitions (single source of truth: `docs/product-definitions.md`)

**Product:** SpaceCoord is a coordination and assurance system for collaborative human-agent work.
Teams distribute complex objectives across independently governed Source Spaces, coordinate through
explicit mandates, requests and dependencies, and assemble versioned, evidence-backed contributions
into verifiable outcomes — with Space View giving live visibility into execution, coordination,
dependencies and outcome health.

**First use case (demoed, not the product's domain):** project owners coordinating parallel human
and AI workstreams during complex vendor evaluations, with acceptance decisions traceable to exact
artifact versions and source-anchored evidence.

## What this is

- **Goal Space**: the shared objective boundary — statement, definition of done, acceptance criteria, accepted outcome.
- **Source Space**: a bounded workstream with a mandate, authorized human/agent contributors, local
  drafts kept separate from published artifacts, and a controlled publication path.
- **Coordination requests**: typed, attributable, stateful (viewing is not acknowledgement).
- **Artifacts + evidence**: immutable versioned contributions with page-anchored source references,
  deterministic structural verification, and human-owned acceptance.
- **Space View**: causal coordination diagnostics from durable events — traces, dependency blocks,
  not a token dashboard.

The MVP demonstrates one Fireworks-backed agent executor (Nexus Auto router via the documented
inference API, JSON-schema-constrained findings), human contributors, deterministic evidence checks
and human acceptance, on a fictional vendor-evaluation workflow.

## Repository layout

- `docs/product-spec/` — product thesis, functional spec, architecture, coordination contract.
- `docs/implementation/` — engineering handoff (16 docs), OpenAPI contract, DB migration draft,
  and the evidence-verified addendum (live API smoke tests, stack decision).
- `demo-fixtures/` — fictional vendor documents for the demonstration. All vendor content is fictional.

## Honest limits (pre-build)

- One execution runtime adapter (Fireworks). No cross-runtime federation, no A2A in MVP.
- Evidence checks are structural (quote occurs on the cited page) — they do not certify truth,
  authenticity or legal compliance. The final vendor decision is human-owned.
- Not market-validated. The thesis is a hypothesis until target-user discovery says otherwise.

## Build-time AI use

Built with Hermes Agent routed through Fireworks Nexus Auto (`nexus hermes`). App runtime inference
is a separate integration (server-side API key). Disclosed per buildathon rules.

## License

TBD before submission (MIT intended).
