/**
 * CLI error taxonomy. Mirrors the exit-code contract of Factory's `droid exec` (stable,
 * scriptable exit codes) applied to SpaceCoord's API semantics:
 *
 *   exit 0 — success (machine envelope {ok:true,data} on stdout with --json)
 *   exit 1 — domain error (API error envelope {ok:false,error:{code,message,details?}} on stderr)
 *   exit 2 — usage error (bad flags/arguments; nothing was sent to the server)
 */

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.code = "USAGE";
  }
}

/**
 * A domain failure: either a SpaceCoord API error envelope (error.code/message/details
 * straight from the server, e.g. TASK_TRANSITION_INVALID, IDEMPOTENCY_KEY_REUSED) or a
 * CLI-detected domain condition (e.g. refusing to accept a failed verification).
 */
export class DomainError extends Error {
  constructor(code, message, details = undefined, status = undefined) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
    this.status = status;
  }
}

export function errorEnvelope(error, requestId = undefined) {
  const envelope = {
    ok: false,
    error: {
      code: error.code ?? "INTERNAL",
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
  if (requestId) envelope.request_id = requestId;
  return envelope;
}
