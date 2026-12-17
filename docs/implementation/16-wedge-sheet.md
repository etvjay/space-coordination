# Wedge sheet — SpaceCoord — 2026-12-17

Tier: ecosystem track (Fireworks Ultra-fast Buildathon, Indie)
Venue: Fireworks Ultra-fast Buildathon — roadmap surface we build into: **Nexus Auto as the execution
substrate for agent work** (rules make Nexus usage mandatory; kickoff rubric rewards "Nexus model
option" disclosure; sources: ultra-fast-buildathon.fireworks.ai rules + kickoff slides 12-14-26,
read 2026-12-17, archived in internal RESOURCES.md §7)
Venue-fit sentence: This venue wants agents doing real work on Fireworks Nexus to exist; we are the
coordination and assurance layer for exactly that work.

First customer: **A security/ops lead running a vendor evaluation** (the project owner role in the
demo) — current workaround: email threads, shared drives, chat archaeology and manual evidence
collection across 2–5 parallel reviewers, human and increasingly agentic.
Sourced pain numbers (primary reports, read 2026-12-17):
- Buyers spend on average **37.4 hours/week** conducting vendor assessments; 58% spend >30 h/week
  (Whistic 2025 TPRM Impact Report, n=525 risk/security professionals, avg company 3,100 employees —
  lp.whistic.com/hubfs/2025_Impact_Report.pdf).
- The average vendor takes **12 days to respond** to an assessment request; a complete response
  takes 4.8 hours of work spread over days or weeks; **84% of assessment responses require
  additional follow-up** (Whistic 2025, same survey).
- Teams spend **9 working weeks per year** on vendor security reviews, up from 7 the prior year
  (Vanta State of Trust 2025).
- **60% of organizations take 4 to 12+ months** to complete one third-party risk assessment
  (Ponemon/ProcessUnity State of Third-Party Risk Assessments 2026, n=1,465).
- **81% name "waiting for information from the third party" as the top cause of delay** — more than
  double the next cause (Compliance Week/Diligent, State of Third-Party Risk & Integrity 2026).

The 12-day response latency and the 81% waiting-for-information cause are precisely what our
metrics expose: acknowledgement latency and blocked duration, measured live, per dependency,
with named owners — instead of invisible until the deadline slips.

Local rail / local pain: The painful job is not "manage tasks"; it is **"decide whether to accept a
vendor, and defend that decision with evidence that traces to exact sources"** — a compliance-shaped
job where evidence, versions and accountability are the product, not a feature. A global team cannot
copy this in a sprint because the hard part is not UI; it is the discipline: immutable versions,
source-anchored evidence, deterministic checks, mandate boundaries and an event ledger that stays
honest under adversarial review.

Founder fit (one sentence): Indie operator who builds with and on agent infrastructure daily (this
entry is itself coordinated through a Hermes-agent + Fireworks Nexus pipeline, disclosed in the
submission); no external operator credentials claimed. Evidence: build log in repo history.

Mechanism (one line): Contributions become **immutable, versioned artifacts carrying source-anchored
evidence, checked deterministically and accepted only by mandated humans** — coordination state
(requests, dependencies, blocks) is first-class and measured, not reconstructed from chat history.
Diagram: docs/product-definitions.md hierarchy + docs/implementation/02 (domain model).

Business model: No fees today; MIT open source. Validation plan: if teams outside the demo ask to
run their own Goal Spaces, that is the wedge signal; pricing only after that demand exists.

One-liner: SpaceCoord lets a security/ops lead running a vendor evaluation coordinate human and AI
workstreams through bounded, mandated Source Spaces, so every acceptance decision traces to an exact
artifact version and source-anchored evidence — with acknowledgement latency, blocked duration and
evidence completeness measured live (industry baseline it attacks: 12-day average vendor response,
37.4 h/week spent assessing, 84% of responses needing follow-up).

First 10 users / channel: HackerSquad judges + walkthrough attendees (Dec 19 03:00 UTC), Fireworks
community (Discord/slides), X post with demo video + repo link on submission day; no paid channels.

Kill criteria: (a) If the vertical slice cannot produce a real cross-space request + human-supplied
evidence + deterministic check + acceptance in one demo run by Dec 19 EOD, the mechanism demo is
not real and we cut to a narrower single-space evidence-verification story. (b) If Fireworks
router responses become unreliable enough that the live run cannot be trusted (checked at every
gate), we disclose degradation and demo on recorded runs. Decisions by owner.

## Note on numbers

The 12-day / 37.4-hour / 84% figures are the *industry pain baseline*, cited to primary surveys.
They are not claims about SpaceCoord's performance. What SpaceCoord claims and will demonstrate is
**measurement**: the same quantities (response latency, time-blocked, follow-up/completeness rate)
made visible live per dependency in a single evaluation. Any improvement claim is made only from
our own demo run data, labelled as a single fictional-case demonstration.
