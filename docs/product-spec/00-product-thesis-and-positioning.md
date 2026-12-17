# 00 — Product Thesis and Positioning

**Version:** 0.2  
**Date:** 17 December 2026  
**Status:** Revised hypothesis; not yet market-validated

## 1. Product definition

A coordination and assurance layer for work performed by multiple humans and AI agents across independent workspaces and execution systems.

It gives each workstream a defined responsibility, scope, authorized contributors, context boundary and publication interface. It connects those workstreams to a shared objective through explicit requests, dependencies and handoffs. It preserves the provenance of submitted contributions and makes progress, blockages and acceptance visible in Space View.

### Positioning by layer

| Layer | Position | Meaning |
|---|---|---|
| Product positioning | Human-agent coordination and assurance layer | Coordinates responsibilities and contributions across people and agents. |
| Architectural direction | Execution-runtime-neutral coordination infrastructure | The coordination model should not require every contributor to run on one agent framework. |
| Initial experience | Collaborative execution application | A team creates a goal, provisions Source Spaces, assigns contributors, coordinates work and accepts evidence-backed contributions. |

The architecture is intended to become composable infrastructure. The buildathon entry is an application proving the core lifecycle, not a claim that a public coordination protocol has already been standardized or adopted.

### One-sentence thesis

**When a goal depends on work from multiple people and agents, the system makes ownership, handoffs, dependencies, evidence and acceptance explicit across independent workspaces, so the team can understand not only what was done but whether the combined result is defensible.**

## 2. The problem

The problem is not simply that people need more agents or another place to chat. The problem is the coordination and assurance gap between independent execution and an accountable shared outcome.

A complex objective may involve research, operations, engineering, finance, security, procurement and human decision-makers. Their work may happen in different applications, repositories, model runtimes, documents and conversations.

The team lead must often reconstruct the overall state manually:

- Who owns each deliverable, and under what authority?
- Which output is the version that downstream work actually used?
- Has a handoff been received, acknowledged and resolved?
- What is blocked, and which other work is affected?
- Does a task marked complete have an actual artifact and evidence?
- Was the artifact checked against the right acceptance criteria?
- Who accepted it, and what exactly did they accept?
- Can the team explain why the final outcome should be trusted?

Task status, agent traces, chat messages, files and approvals may each exist, but the relationship between them and the shared objective can remain fragmented. The result is coordination overhead, stale assumptions, duplicated effort, hidden dependencies, avoidable rework and weak provenance.

**Hypothesis to validate:** Teams with cross-functional work and multiple human/agent contributors will pay for, adopt or integrate a layer that reduces this reconstruction burden and makes the final contribution chain inspectable.

Do not claim that existing tools cannot solve this. Factory Workstreams, Microsoft Agent Framework, LangGraph, workflow platforms and project-management integrations already address substantial parts of the problem. The product must prove that the remaining gap is important enough to justify a separate layer.

## 3. Initial user and beachhead

### Primary user

A project owner, operations lead, delivery lead or accountable reviewer coordinating a consequential deliverable across several contributors and tools.

### Initial beachhead hypothesis

Cross-functional business evaluations where the final decision depends on independently prepared evidence and review. Examples include vendor evaluation, procurement review, security assessment, implementation readiness and due-diligence dossiers.

These workflows have useful properties for the product:

- several workstreams can proceed in parallel;
- outputs are not all code;
- one workstream's artifact can become another's dependency;
- evidence and version identity matter;
- some criteria can be checked deterministically;
- final acceptance should remain with an accountable human.

This is a target segment hypothesis, not a validated customer segment.

### Secondary users

- Human contributors responsible for one workstream.
- Agent operators configuring identity, tools and mandates.
- Developers integrating external execution systems.
- Reviewers who inspect evidence and accept or reject contributions.

## 4. Core job to be done

“When an outcome depends on work from several people and AI systems, help me assign bounded responsibility, coordinate dependencies, see where collaboration is failing, and establish which submitted contributions actually support the accepted result.”

## 5. What the product is and is not

### It is

- A goal-level coordination model.
- A place to define responsibility, mandate and context boundaries.
- A system for explicit cross-space requests, dependencies and handoffs.
- A contribution lifecycle that distinguishes draft, submission, verification, acceptance and integration.
- An event-backed operational view of coordination and its effects on the goal.
- An integration surface for human contributors and external execution runtimes.

### It is not

- A replacement for every agent runtime or workflow engine.
- A general-purpose project-management suite.
- A chat application with an activity feed.
- A universal coding-agent product.
- A compliance, legal or procurement authority.
- A model that can certify its own work.
- A promise that all external runtimes are already interoperable.

## 6. Core product model

### Goal Space

The shared objective boundary. It owns the goal statement, constraints, definition of done, acceptance criteria, workstream map and accepted outcome.

### Source Space

An independently governed workstream under a Goal Space. It has:

- a mandate and explicit responsibility;
- authorized human and agent contributors;
- a bounded context view;
- tasks and working sessions;
- permitted tools and execution capabilities;
- local drafts and artifact versions;
- dependencies and coordination interfaces;
- a controlled publication path to other spaces and the Goal Space.

A Source Space is not a person, agent, session, chat channel or task. Multiple principals may participate in one Source Space; a principal may participate in multiple spaces under different mandates.

### Principal

A human or agent identity that can be granted scoped membership and authority.

### Mandate

A grant of responsibility and bounded authority. It specifies allowed operations, resource limits, context access and approval gates. A mandate is not merely a prompt or job description.

### Work Session

A contributor-specific execution context within a Source Space. A session is not the authoritative source of shared state or acceptance.

### Coordination Request

A typed, attributable request between a requester and a recipient. It may ask for information, an artifact, a review, clarification, action or resolution of a dependency.

### Artifact and Evidence

An Artifact is a versioned contribution. Evidence supports specific claims about the artifact or goal. A model response is not automatically an artifact, and an artifact is not automatically accepted.

### Verification and Acceptance

Verification evaluates an artifact or goal against defined criteria. Acceptance is an accountable decision made by an authorized human or deterministic policy. Model-assisted review is advisory unless the specific criterion is safely and explicitly delegated to a machine-checkable rule.

### Space View

The goal-level observability and diagnostic surface. It reconstructs coordination traces and dependencies from durable domain events and execution telemetry.

## 7. The core loop

1. Define a Goal Space and measurable definition of done.
2. Divide the goal into Source Spaces with bounded responsibilities.
3. Issue mandates and assign human/agent principals.
4. Execute tasks in isolated working sessions.
5. Coordinate through explicit requests, dependencies and handoffs.
6. Publish versioned artifacts with provenance and evidence.
7. Run deterministic checks and review.
8. Accept, request revision or reject the contribution.
9. Integrate accepted contributions into the Goal Space.
10. Use Space View to identify bottlenecks, failed handoffs and outcome gaps.
11. Close the Goal Space only when the goal-level acceptance criteria are satisfied.

## 8. Product value

The product should create value in four observable ways:

| Value | Observable result |
|---|---|
| Less coordination chasing | Requests have owners, recipients, states and deadlines; stakeholders can inspect their status. |
| Fewer hidden dependencies | Blocked work is linked to the prerequisite and affected downstream work. |
| More trustworthy contributions | Submitted versions carry provenance, evidence and review decisions. |
| Faster diagnosis | The owner can trace a blockage or failed outcome to the event sequence that caused it. |

Do not promise quantified time savings until measured in real workflows.

## 9. Proposed differentiation

The proposed distinction is the combination of:

1. **Workstream-level governance:** Source Spaces are responsibility, context and contribution boundaries rather than merely agent sessions.
2. **Controlled publication:** Local drafts remain local; a specific artifact version is deliberately submitted to another space or the parent objective.
3. **Cross-runtime coordination direction:** The coordination layer owns goal-level state while execution adapters connect different agent runtimes and ordinary human work.
4. **Outcome-linked provenance:** The system connects an accepted result to the exact contribution versions, evidence and review decisions used.
5. **Causal coordination diagnostics:** Space View explains how one request, missing artifact or failed handoff propagated into blocked work and goal risk.

These are product design claims to demonstrate, not proven competitive advantages. Factory Workstreams already provides parallel agents, orchestrator delegation, tasks, a synchronized shared folder, pull-request review, multiplayer steering, agent profiles, machine placement and automations. Microsoft Agent Framework already provides explicit workflows, multi-agent patterns, checkpoints, human-in-the-loop and observability. See `04-competitive-analysis-and-market-validation.md`.

## 10. Buildathon MVP

### Must work

- Create one Goal Space with explicit acceptance criteria.
- Create at least three Source Spaces with distinct mandates.
- Assign human and Fireworks-backed agent contributors.
- Keep local drafts separate from published artifacts.
- Create and resolve a structured cross-space request.
- Represent a dependency and show its blocked downstream effect.
- Produce a real model-generated artifact from supplied demo documents.
- Attach source references and execution provenance.
- Run at least one deterministic evidence-completeness check.
- Allow a human to request revision or accept a contribution.
- Show the coordination trace and resulting state changes in Space View.

### Explicitly not required for the buildathon

- A production-grade multi-tenant identity provider.
- Arbitrary runtime federation.
- A complete A2A adapter implementation.
- Nested delegation beyond one level.
- Autonomous intervention or self-modifying authority.
- General workflow scheduling.
- Fine-grained document collaboration.
- Multi-region deployment, enterprise SSO or compliance certifications.

The MVP must not fake capabilities it does not implement. A future adapter interface is not the same as working interoperability.

## 11. Product success measures

Instrument these only when their inputs are reliable:

- **Acknowledgement latency:** time from coordination request creation to acknowledgement.
- **Resolution latency:** time from request creation to resolution or decline.
- **Blocked duration:** time a task or space is blocked by an unresolved dependency.
- **First-pass acceptance rate:** submitted artifact versions accepted without a revision request divided by reviewed submissions.
- **Revision rate:** submissions receiving a revision request divided by reviewed submissions.
- **Dependency escape rate:** downstream work started or completed while required dependencies are unresolved.
- **Evidence completeness:** required criteria with at least one valid, linked evidence item divided by required criteria.
- **Accepted outcome throughput:** accepted contributions and goals per period.
- **Cost per accepted outcome:** only when actual model/runtime cost is available and attributable.

Do not collapse these into an opaque single “health score” in the MVP. Display the underlying facts, denominator, sample size and freshness.

## 12. Critical risks

1. **Insufficient differentiation:** Existing products may already satisfy the target user's needs.
2. **Integration burden:** A useful cross-runtime layer requires adapters and durable identity mapping.
3. **Coordination overhead:** Formal requests and artifact publication can become bureaucracy if the workflow is too heavy.
4. **Evidence quality:** A source reference does not prove that a claim is true; it only improves traceability.
5. **Authority ambiguity:** Agent and human permissions must be enforced in backend operations, not only described in prompts.
6. **Telemetry noise:** Excess events can make Space View less useful; instrument meaningful operations, not every token or UI click.
7. **Cold start:** The product needs integration into existing tools to avoid becoming another place teams must manually update.

## 13. Product thesis validation gate

Do not call the thesis validated until at least three target teams describe recent examples of the same coordination problem, demonstrate current workarounds, and agree to test the workflow with real tasks. A positive reaction to the concept is not sufficient evidence.
