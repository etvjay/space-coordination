# 04 — Competitive Analysis and Market Validation

**Version:** 0.2  
**Research date:** 17 December 2026  
**Status:** Current public-documentation comparison; not an exhaustive product teardown

## 1. Executive conclusion

The original concept is not differentiated merely because it supports multiple agents, parallel work, human participation, isolated execution, activity telemetry or a live topology view. Existing products already cover substantial portions of those capabilities.

The strongest product hypothesis is narrower:

> A coordination and assurance layer that links workstream responsibility, cross-space requests, artifact versions, evidence, verification and acceptance to one shared goal, while remaining independent of the runtime that performs the work.

This is a plausible distinction, not a validated moat. The buildathon should demonstrate the lifecycle and collect user feedback. It should not claim to be the first multi-agent collaboration system or the only product with agent observability.

## 2. Closest direct competitor: Factory Droid Workstreams

Factory's official Workstreams documentation describes an orchestrator that receives a goal, splits it into areas, starts agents, coordinates their parallel work and brings outputs back as pull requests. It exposes agent sessions, machines, a shared folder, tasks, pull requests and ongoing automations.

Documented capabilities include:

- An orchestrator that decomposes a goal, delegates to agents and asks the user when a decision is theirs.
- Droid sessions started for individual work areas.
- Execution across fresh cloud computers, managed computers or the user's own computer.
- A shared folder that the orchestrator and agents can all read and change across machines.
- Tasks with statuses, notes and links to agents, pull requests, files and related pages.
- Human steering and review, including multiplayer workstreams when configured for an agent profile.
- Agent profiles with shared organizational identity, credentials, connector access, machine configuration and audit/usage attribution.
- Recurring automations that return results to the workstream.

Primary sources:

- [Workstreams overview](https://docs.factory.com/workstreams/overview)
- [Shared folder](https://docs.factory.com/workstreams/shared-folder)
- [Tasks](https://docs.factory.com/workstreams/tasks)
- [Settings and usage](https://docs.factory.com/workstreams/settings)
- [Automations](https://docs.factory.com/workstreams/automations)

### Direct overlap

| Capability | Factory Workstreams | Proposed product |
|---|---|---|
| Goal-level work | Explicit goal owned by an orchestrator | Goal Space |
| Parallel execution | Orchestrator starts multiple Droid agents | Multiple contributors across Source Spaces |
| Task tracking | Tasks with status, notes and links | Tasks with explicit dependency and acceptance references |
| Shared memory/context | Synchronized shared folder across workstream agents | Goal context plus per-space scoped context and publication |
| Multiple humans | Multiplayer workstreams and shared steering | Humans as first-class principals with scoped memberships |
| Machine isolation | Agents may run on separate machines | Logical responsibility/context boundaries; runtime isolation through adapters |
| Agent identity/authority | Agent profiles and organizational controls | Principal, membership and mandate model |
| Artifacts | Files, findings, deliverables, pull requests | General versioned artifacts and evidence |
| Review | Human review and pull-request review | Explicit artifact-version review and acceptance records |
| Operational visibility | Task states, usage, automation dashboards and session behavior | Goal-level coordination traces, dependency effects and contribution acceptance |

### What is actually different in the documented design?

1. Factory's documented workstream model is centered on an orchestrator and Droid sessions. The proposed system's coordination layer is intended to govern work performed by different human and agent execution systems.
2. Factory's shared folder is intentionally shared and writable by the orchestrator and every agent in that workstream. The proposed Source Space model distinguishes local working context from explicitly published, versioned contributions. This is a difference in default information architecture; it is not proof that Factory cannot be configured with other access controls or integrations.
3. The proposed product treats a submitted artifact version, its evidence, verification result and acceptance decision as separate domain objects linked to the Goal Space. Factory documents task and PR review, but the comparison does not establish that Factory lacks other evidence or audit features.
4. The proposed product's central output is a traceable, accepted goal-level result rather than primarily a set of agent deliverables and pull requests.

### What we must not claim

Do not claim that Factory:

- has no multiplayer or human collaboration;
- has no task tracking or dependency handling;
- has no isolated machines;
- has no audit/usage telemetry;
- has no review or approval path;
- cannot work with MCP servers, external systems or other integrations;
- cannot deliver non-code artifacts.

The public documentation already contradicts several of these claims. The fair claim is that Factory's native workstream experience is designed around Droid orchestration and shared workstream context, while our proposed abstraction separates goal-level governance from execution runtime.

## 3. Adjacent systems and standards

| System | Verified strength | Product implication |
|---|---|---|
| [LangGraph](https://docs.langchain.com/oss/python/langgraph/overview) and LangSmith | Stateful agent/workflow orchestration, persistence, human interruption and tracing/evaluation tooling | Do not build a competing graph runtime. Integrate or observe it through an adapter later. |
| [Microsoft Agent Framework](https://learn.microsoft.com/en-us/agent-framework/workflows/) | Sequential/concurrent/handoff/group-chat patterns, graph workflows, human-in-the-loop, checkpoint/resume, spans/metrics/events and topology visualization | Multi-agent orchestration and observability are already mature framework capabilities. Product distinction cannot rest on those alone. |
| [A2A Protocol 1.0](https://a2a-protocol.org/v1.0.0/specification/) | Standard task, message and artifact exchange between independent agent systems | Use A2A as a transport/interoperability option. Do not reinvent agent-to-agent messaging. |
| [MCP](https://modelcontextprotocol.io/) | Standardized model/client access to tools and contextual resources | Use MCP for authorized tool/resource access, not as the goal/acceptance protocol. |
| [OpenTelemetry](https://opentelemetry.io/docs/specs/semconv/) | Common trace, metric and log semantic conventions; GenAI conventions are maintained in the OTel GenAI repository | Export/ingest standard telemetry. Keep durable business events separate. |
| [Temporal](https://docs.temporal.io/) | Durable execution and recovery for long-running workflows | Consider for later execution reliability; do not reimplement it in the MVP. |
| [n8n](https://docs.n8n.io/) / [Dify](https://docs.dify.ai/) | Workflow automation, integrations and AI workflow construction | Do not compete as another general workflow canvas. Integrate with existing workflows. |

Note: This is a capability-level comparison based on public documentation, not a full pricing, usability, security or customer interview study.

## 4. Positioning to test

### Proposed positioning

**The coordination and assurance layer for work performed across humans, AI agents and independent execution systems.**

### Short product explanation

Create a shared goal, divide responsibility into Source Spaces, let people and agents work in their own authorized contexts, and coordinate through explicit requests and dependencies. Every contribution is published as a versioned artifact with its evidence and review history. Space View shows where work is moving, where it is blocked and how accepted contributions support the final outcome.

### Avoid these weaker claims

- “A multi-agent collaboration platform.” Too broad and crowded.
- “A live dashboard for AI agents.” Existing agent observability tools already do this.
- “A better Factory.” No evidence supports a direct superiority claim.
- “The universal protocol for agents.” No interoperable implementation or governance process exists yet.
- “Verifiable AI work.” Too absolute unless the verification criteria and evidence type are explicitly defined.

## 5. Why someone might adopt it

The likely user has a complex deliverable where:

- responsibility is split between departments or independent contractors;
- contributors use different agent runtimes or work tools;
- downstream work depends on the exact version of another contributor's output;
- work products include documents, data, decisions and code, not just pull requests;
- the final result needs traceable evidence and accountable approval.

The product should integrate with existing tools and become the coordination record, not force every person to move their entire workflow into a new application. This integration-first posture is a product hypothesis to test.

## 6. Competitive threats and falsification tests

| Threat | Falsification test | Response if true |
|---|---|---|
| Factory already handles the full use case | Ask teams using Workstreams to demonstrate cross-functional non-code deliverables, artifact evidence, acceptance and dependency traces | Do not compete in that segment; find a narrower workflow or abandon the layer |
| Project management tools plus Slack are sufficient | Observe whether operators can identify the exact accepted artifact version, source evidence and causal blocker without manual reconciliation | If reconciliation is cheap and rare, the product is not urgent |
| A2A plus an event backend is sufficient | Prototype the workflow using existing A2A task/artifact semantics plus ordinary storage and compare complexity | If our domain model adds little, publish a lightweight extension instead of a platform |
| Formal requests create bureaucracy | Measure how many handoffs need structured state versus informal messaging | Keep only high-value typed requests; allow lightweight updates for low-risk work |
| Cross-runtime integration is too expensive | Test one actual external runtime adapter and measure the mapping work | Narrow initial runtime support; do not promise universal compatibility |
| Evidence links create false confidence | Have a reviewer test whether references really support each claim | Add human source review and criterion-specific verification; never imply reference presence proves truth |

## 7. Customer discovery plan

Interview five to eight people who have recently coordinated a multi-contributor deliverable. Include at least two people who already use agent workstreams or orchestration tools.

Ask about a recent completed project, not hypothetical future behavior:

1. What was the outcome and how was work divided?
2. Which humans, agents and tools participated?
3. Where were ownership, status and decisions recorded?
4. Describe the last handoff that went wrong or required chasing.
5. How did you know which artifact version downstream work used?
6. How did reviewers establish that the deliverable met its requirements?
7. How did you reconstruct the cause of a delay or failed result?
8. Which existing products did you consider or use to address this?
9. What is the cost of the problem: delay, rework, risk, coordination hours or audit burden?
10. Would you run one real workstream through a prototype using your own task and evidence?

Do not pitch before collecting the last-project workflow. Record the exact workaround, frequency, consequence, existing budget and adoption objection.

### Evidence threshold before stronger positioning

- At least three interviewees independently describe the same recurring coordination failure.
- At least two are willing to test the workflow using a real, bounded project.
- The prototype is materially better than their current process for finding a blocked handoff and identifying the accepted contribution version.
- A user identifies a credible owner/budget or integration route.

## 8. Product decision

Proceed with a focused prototype, but treat cross-runtime coordination and outcome-level assurance as hypotheses to test. Do not yet invest in a universal protocol, agent marketplace or a broad enterprise platform.
