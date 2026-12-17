# 15 — Buildathon Submission Brief and Video Outline

## 1. Working project description

**Working title:** Space View (product name not yet selected)

**One-line description:** A coordination and assurance layer that makes work performed by multiple humans and AI agents traceable to an accepted outcome.

**Problem:** When a business decision depends on work spread across independent people, agents and tools, the owner must manually reconstruct who is responsible, which handoffs are waiting, what evidence supports each finding and which exact version was reviewed. Task completion and agent activity do not establish that the combined outcome is defensible.

**Approach:** Organize an objective into governed Source Spaces, give contributors bounded mandates, coordinate dependencies through explicit requests, collect versioned artifacts and source evidence, run deterministic checks and preserve human acceptance. Space View reconstructs the causal chain and shows which dependency is blocking progress.

**Target user:** project owner or operations lead coordinating a decision that depends on multiple contributors and evidence.

## 2. What is actually new in the buildathon project

The project should not claim to be the first multi-agent orchestrator, workstream tool, event timeline or observability product.

The prototype demonstrates a specific combination:

- Source Spaces as responsibility, context and contribution boundaries;
- explicit cross-space coordination requests and required dependencies;
- immutable artifact versions linked to source evidence;
- deterministic evidence-structure checks separated from human acceptance;
- Space View causal diagnostics tying a request to blocked tasks, a revised contribution and an accepted version.

This is a product hypothesis. Do not claim competitive superiority without measured evaluation.

## 3. How Fireworks is used

Two separate uses must be explained accurately:

1. **Nexus during development:** the coding agent was connected to Fireworks Nexus and performed meaningful implementation work on this repository. The builder should show the actual harness, Nexus model option and a real coding task that contributed to a shipped code change.
2. **Fireworks inside the application:** a named Fireworks-hosted model performs the vendor-evidence analysis task. Its structured response is validated by the backend and stored as a draft artifact. The model does not approve the vendor or mutate authoritative coordination state.

Do not imply that Nexus CLI is the same as the application's Fireworks inference call.

## 4. Suggested demo video sequence

The exact video duration and upload instructions must follow the current HackerSquad submission guide. The following is a narrative outline, not a claim that the application is already implemented.

### Opening: problem and user

Explain that a project owner needs to evaluate a vendor. Research, security review and the final decision depend on separate contributions. The problem is not generating another report; it is knowing whether the work is coordinated, evidence-backed and accepted.

### Show Goal Space and Source Spaces

Create or open the evaluation objective. Show the criteria and independent workstreams. Explain that a Source Space holds responsibility and controlled context, not just a chat session.

### Run the Fireworks-backed task

Upload or inspect the fictional initial vendor packet. Start the Due Diligence task. Show that the application made a real Fireworks call and that the resulting structured findings contain source document/page references. Explain that the output is a draft, not an accepted answer.

### Demonstrate a coordination failure

In Security Review, show that retention/deletion information is missing. Create an `input_required` request to Due Diligence and link it to the review task and criterion. Show Space View identifying the dependency and blocked task.

### Resolve it with a human contribution

Acknowledge the request. Upload the withheld fictional addendum as a human. Ask the Fireworks-backed agent to create a revised evidence artifact. Show the new version id and page/quote reference.

### Verify and accept

Run the deterministic structural evidence checker. Explain exactly what it proves and does not prove. As the authorized human, accept the exact artifact version.

### Show Space View and conclusion

Return to the trace. Show the request, response, dependency resolution, verification and acceptance linked to the final goal. Close with the claim that the system makes cross-contributor work inspectable and accountable, not that it guarantees business decisions are correct.

### Nexus explanation

Show the actual Nexus configuration/usage proof in a redacted way. Explain which implementation work the coding agent performed through Nexus and distinguish this build-time path from the in-app Fireworks model execution.

## 5. Project overview draft

Use as a starting point and revise to match the implementation that actually ships:

> Space View is a coordination and assurance layer for work performed by multiple humans and AI agents. Teams divide a shared objective into independently governed Source Spaces, each with its own responsibility, contributors and bounded authority. When one workstream needs something from another, it creates an explicit request and dependency instead of relying on a hidden chat handoff. Contributions are versioned, linked to evidence and checked before an authorized person accepts them. Space View traces the request, response, artifact, verification and acceptance so a project owner can see where collaboration is blocked and what supports the final outcome.
>
> The demo uses a fictional vendor-evaluation workflow. A Fireworks-backed agent analyses supplied documents and returns structured findings with source references. When the security review discovers missing retention information, it requests the missing evidence from another Source Space. A human supplies a withheld addendum, the agent produces a revised contribution, deterministic checks validate the source anchors, and an authorized human accepts the exact artifact version. The application records and visualizes the coordination chain.
>
> Current limitations: the prototype demonstrates one Fireworks runtime adapter, fictional source documents, structural evidence validation and human final acceptance. It does not certify vendor compliance or yet provide general-purpose interoperability with external agent runtimes.

Only retain claims verified in the submitted build.

## 6. Claims to avoid

- "The first platform for human-agent collaboration."
- "Fully autonomous vendor approval."
- "Verifies that vendor claims are true."
- "Certifies security or compliance."
- "Works with any agent framework" unless at least two independent runtime integrations are implemented and tested.
- "A public coordination protocol" unless a versioned external contract, interoperability tests and adopters exist.
- "Real-time" if the deployed app only polls or updates after refresh. Describe the actual behaviour.
- "Fireworks Nexus powers every application agent" if the app uses the separate serverless Fireworks inference API.
- Any fabricated latency, cost savings, productivity or quality claim.

## 7. Submission material checklist

- [ ] Project title and concise overview.
- [ ] User/problem/approach.
- [ ] Public repository with setup instructions.
- [ ] Exact commit/archive that judges will assess.
- [ ] Working public demo URL and access instructions.
- [ ] Demo video with human speaker and genuine on-screen run.
- [ ] Track, model option and coding harness.
- [ ] List of every builder.
- [ ] Redacted private Nexus usage proof for each builder.
- [ ] Short note linking Nexus work to actual repository changes.
- [ ] Disclose material AI assistance and third-party components.
- [ ] State limitations and fixture/mock boundaries.
- [ ] Recheck current eligibility and submission guide immediately before upload.
