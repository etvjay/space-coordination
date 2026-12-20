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

> Nexus activity on this account is SpaceCoord, end to end. Build time: the coding agent
> (Hermes Agent) routed through Nexus Auto planned and wrote the repo (schema, store, API,
> tests) with me reviewing every commit. Runtime: the product's own due-diligence agent calls
> Nexus Auto server-side (model "auto", open-weight models only) — every live execution in the
> demo (glm-5p3, deepseek-v4p1-flash-1214-ultrafast) went through Nexus, with per-execution
> cost recorded on the execution rows in the app's own database. The Analytics screenshot
> covers both build-time and in-product traffic in the window; the Savings screenshot shows
> the estimated savings versus list pricing.

## Where these go in the submission

HackerSquad Builder Portal → project form → the Nexus usage proof section (private, not
public). Keep the originals in this folder, redacted copies get uploaded.

## While you are in the Nexus dashboard (2 minutes, optional but useful)

- Check API keys: one dead key (`nexus-cli-83dde7ea731908`) is still listed at
  nexus.fireworks.ai/settings/api-keys — revoke it (housekeeping, no rush).
