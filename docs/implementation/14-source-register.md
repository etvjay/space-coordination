# 14 — Source Register and Current Provider Facts

**Checked:** 17 December 2026. Provider APIs, buildathon rules, model catalogs and CLI behaviour can change. Recheck before implementation and submission.

## Fireworks Buildathon

- Official buildathon page: https://ultra-fast-buildathon.fireworks.ai/
- Official rules: https://ultra-fast-buildathon.fireworks.ai/rules

Current rule facts checked:

- Build period: 14–20 December 2026.
- Deadline: 21 December 2026 at 07:59 UTC, which is 08:59 WAT.
- Solo builders and teams up to five are allowed in both Indie and Startup tracks.
- Each participant registers individually and must receive approval.
- Build from a location where Nexus and selected model option are allowed and available.
- Project must be new and use Nexus for meaningful work during the event.
- Submission requires a project overview, public GitHub repository and demo video.
- Demo video must include a human speaker. AI-generated voiceovers are prohibited.
- Builder, track, coding agent and Nexus model option must be specified.
- Redacted Nexus usage proof is required from each registered builder.
- Links must remain accessible for judging; preserve timestamped submitted source.

## Fireworks Nexus CLI

- Official CLI repository: https://github.com/fw-ai-external/nexus-cli
- Nexus product: https://fireworks.ai/product/nexus

Current CLI notes checked:

- Installer uses Bash and Node.js 22+ according to the current CLI repository README.
- Codex: `nexus codex`; status: `nexus codex status`.
- OpenCode: `nexus opencode`; status: `nexus opencode status`.
- `nexus model list` lists account-available coding models.
- Fireworks-only Auto option is configured via `nexus auto --providers fireworks`, then the chosen harness is re-run.
- Current CLI README states Nexus Auto model id is `auto`; older FireRouter identifiers are retired.
- The current CLI also documents a Factory Droid harness integration (`nexus factory`). This routes Factory Droid through Fireworks on the builder's local machine; it is a coding-harness integration, not proof that a separate application has a cross-runtime coordination control plane.
- CLI configuration changes apply to local harnesses on the machine where Nexus is run; remote/cloud agents do not inherit the local configuration.

Do not assume a previous CLI install or command syntax is current. Check local `nexus --version` and `nexus help`.

## Fireworks application inference

- Serverless quickstart: https://docs.fireworks.ai/getting-started/quickstart
- Structured outputs: https://docs.fireworks.ai/structured-responses/structured-response-formatting

Current docs show:

- OpenAI-compatible base URL: `https://api.fireworks.ai/inference/v1`.
- Chat completions path: `/chat/completions`.
- Bearer API key authentication.
- A named model id in the `model` field. Current quickstart uses `accounts/fireworks/models/glm-5p3-flash`.
- JSON schema output via `response_format: { type: "json_schema", json_schema: { name, schema } }`.
- The schema should also be described in the prompt. Truncated output (`finish_reason="length"`) must be treated as invalid/incomplete.

No general application endpoint using Nexus CLI's `model: "auto"` is assumed by this pack.

## Interoperability and telemetry standards

- A2A protocol specification: https://github.com/a2aproject/A2A/blob/main/docs/specification.md
- OpenTelemetry semantic conventions: https://opentelemetry.io/docs/specs/semconv/

Use these standards at their respective layers. Do not treat an A2A task status or OTel span as proof of internal contribution acceptance.

## Notes on competitor positioning

Factory documentation should be rechecked before making public comparative claims:

- https://docs.factory.com/workstreams/overview
- https://docs.factory.com/workstreams/tasks
- https://docs.factory.com/workstreams/shared-folder
- https://docs.factory.com/workstreams/settings

The fact that Factory supports Nexus as a coding harness is not evidence that it provides this product's proposed cross-runtime coordination control plane. Conversely, our proposed adapter interface is not evidence that our product already interoperates with Factory or any other runtime.
