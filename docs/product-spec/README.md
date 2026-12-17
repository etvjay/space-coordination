# Human-Agent Coordination and Assurance Layer

**Specification version:** 0.2  
**Date:** 17 December 2026  
**Status:** Revised product thesis and pre-build technical specification  
**Working concepts:** Goal Space, Source Space, Space View  
**Product name:** Not selected

## What changed from v0.1

Version 0.2 responds to competitive research. The original concept overlapped substantially with Factory Droid Workstreams and existing multi-agent workflow frameworks. The revised thesis is narrower and more explicit:

> Coordinate and assure work performed by multiple humans and AI agents across bounded workspaces and execution systems. Make responsibility, handoffs, evidence, acceptance and the relationship to a shared outcome inspectable.

This is not a claim that the category is uncontested or that customer demand has been validated. The product's proposed distinction is a goal-level coordination and assurance model above execution runtimes, with Source Spaces as responsibility, context and contribution boundaries.

## Documents

1. `00-product-thesis-and-positioning.md` — revised problem, target user, positioning, product loop, scope and hypotheses.
2. `01-functional-specification.md` — actors, domain objects, mandates, workflows, states, permission and acceptance rules.
3. `02-architecture-and-system-design.md` — control plane, execution adapters, Fireworks integration, persistence, security and deployment shape.
4. `03-interface-and-demo-specification.md` — application screens, Space View and the revised vendor-evaluation demonstration.
5. `04-competitive-analysis-and-market-validation.md` — evidence-based comparison, claim boundaries, risks and customer-discovery plan.
6. `05-coordination-contract.md` — API operations, event envelope, coordination lifecycle, artifact manifest and runtime-adapter contract.
7. `DECISIONS-AND-OPEN-QUESTIONS.md` — decisions carried forward, revisions, recommended defaults and unresolved items.

## Evidence and status conventions

- **Verified external fact:** supported by a cited current primary source.
- **Product decision:** an architectural or product choice adopted in this specification.
- **Hypothesis:** plausible but not yet validated with target users or a working implementation.
- **MVP implementation:** what the buildathon version is expected to demonstrate.
- **Future capability:** intentionally outside the buildathon implementation.

The product is not implemented merely because this specification describes it. Any feature not demonstrated by a working run must be labelled as planned, mocked or unavailable.

## Important scope boundary

The product direction is execution-runtime-neutral. The buildathon MVP is not a universal runtime platform. It should demonstrate one real Fireworks-backed agent execution, human participation, deterministic verification, explicit cross-space coordination and Space View. A general A2A-compatible external-runtime adapter remains a future integration unless it is implemented and tested independently.

## Research sources

- [Factory Workstreams overview](https://docs.factory.com/workstreams/overview)
- [Factory Workstream shared folder](https://docs.factory.com/workstreams/shared-folder)
- [Factory Workstream tasks](https://docs.factory.com/workstreams/tasks)
- [Factory Workstream settings and usage](https://docs.factory.com/workstreams/settings)
- [Microsoft Agent Framework workflows](https://learn.microsoft.com/en-us/agent-framework/workflows/)
- [A2A Protocol 1.0 specification](https://a2a-protocol.org/v1.0.0/specification/)
- [OpenTelemetry semantic conventions](https://opentelemetry.io/docs/specs/semconv/)
- [Fireworks Nexus product information](https://fireworks.ai/product/nexus)
- [Fireworks chat completions API](https://fireworksai.readme.io/reference/createchatcompletion)
- [Fireworks Ultra-fast Buildathon rules](https://ultra-fast-buildathon.fireworks.ai/rules)

## Reading order

Read `00` and `04` first to understand the product thesis and competitive constraints. Read `05` and `02` for the system contract and architecture. Then use `01` and `03` to implement and demonstrate the product.
