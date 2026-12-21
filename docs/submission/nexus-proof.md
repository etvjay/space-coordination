# Nexus usage proof — screenshots + note (Fireworks Ultra-fast Buildathon)

Required for prize eligibility: **screenshots of the Nexus Analytics AND Savings dashboards**
showing usage during the build window, models used, and cost savings. Token count / spend earn
no judging points; the proof just has to be real. Redact anything private before submitting.

## Screenshot checklist (you, in your own browser, ~5 minutes)

Sign in at https://nexus.fireworks.ai (the account email you registered with for the
buildathon). Then:

| # | Page (exact, per the rubric) | What must be visible | Save as |
|---|---|---|---|
| 1 | **Analytics → Usage** | the build-week dates, total tokens, and model names (`glm-…`, `deepseek-v4p1-flash-…`, plus whatever the router served) | `nexus-analytics-2026-12-20.png` |
| 2 | **Savings** | the last 7 days of savings **and spend** | `nexus-savings-2026-12-20.png` |

Rubric wording: "Keep your Nexus Account ID visible. Hide API keys, email addresses and
billing details." So: your Account ID (`jaydearcadian`, top of nexus.fireworks.ai/settings/profile)
must be in the frame; cover the email/avatar, any API key string and any billing amount. Do
NOT crop out the dates, token counts, model names, savings or spend — those are the proof.
Do not edit the numbers.

## Short note linking Nexus activity to the project (paste into the submission)

Portal question: "How did you use Nexus on this project? Describe one task and what it contributed."

Paste (1,129 chars):

> I used Nexus two ways, both through the Auto router with model auto and open-weight models only.
>
> Build time: Hermes Agent, my coding agent, ran on Nexus Auto for the whole build with me reviewing every commit. It planned the schema and wrote the store, the API, the runtime adapter registry and the test suite (49 files, 425 tests, CI green).
>
> In the product: every SpaceCoord agent execution calls the same auto router server-side. Each execution row records the runtime that served it, the model that answered, token counts, provider-reported cost and latency.
>
> One task: the live evaluation of Pegasystems' published Data Processing Addendum (23 pages, 638 KB). The due-diligence agent requested model auto; Nexus served deepseek-v4p1-flash-1214-ultrafast, 17,156 input and 4,586 output tokens, $0.0133, 4.8 seconds. It produced 8 page-anchored quotes covering all 3 rubric criteria (subprocessor disclosure, data residency, breach notification), deterministic verification passed with 23 of 23 page hashes intact, and a human accepted the draft. The runtime, model, cost and latency are shown on the goal's Performance page.

Shorter version if the field is capped (584 chars):

> Through Nexus Auto (model auto, open-weight only) two ways: Hermes Agent, my coding agent, built the repo on Nexus Auto with me reviewing every commit, and the product's agent runtime calls the same auto router server-side for every execution. One task: evaluating Pegasystems' published Data Processing Addendum (23 pages). Nexus served deepseek-v4p1-flash-1214-ultrafast, 17,156 input and 4,586 output tokens, $0.0133, 4.8 seconds; the run produced 8 page-anchored quotes covering all 3 rubric criteria, verification passed with 23 of 23 page hashes intact, and a human accepted it.

## Where these go in the submission

HackerSquad Builder Portal → project form → the Nexus usage proof section (private, not
public). Keep the originals in this folder, redacted copies get uploaded.

## While you are in the Nexus dashboard (2 minutes, optional but useful)

- Check API keys: one dead key (`nexus-cli-83dde7ea731908`) is still listed at
  nexus.fireworks.ai/settings/api-keys — revoke it (housekeeping, no rush).
