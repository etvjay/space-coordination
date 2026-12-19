/**
 * spacecoord health — GET /api/health.
 *
 * Process/build status and the current mode (live vs mock) only; the endpoint returns no
 * secrets. The cheapest possible "is my --url right / is the backend live" probe, and the
 * gate the demo command uses before spending a provider call.
 */

const HELP = `spacecoord health — deployment status (GET /api/health; anonymous)

Usage:
  spacecoord health

Prints status, mode (live | mock), store kind and live_backend_ready. No session needed.`;

export default {
  flags: {},
  help: HELP,
  async run(ctx) {
    const { body } = await ctx.client.request({ path: "/api/health", auth: false });
    ctx.human([
      `status:     ${body?.status ?? "?"}`,
      `mode:       ${body?.mode ?? "?"}${body?.mock_mode === true ? " (mock)" : ""}`,
      `store:      ${body?.store ?? "?"}`,
      `backend:    ${body?.live_backend_ready === true ? "live-ready" : String(body?.live_backend_ready ?? "?")}`,
      `time:       ${body?.time ?? "?"}`,
    ]);
    ctx.emit(body);
  },
};
