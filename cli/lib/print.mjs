/**
 * Output helpers. Two channels, strictly separated:
 *
 *   stdout — the result (human text, or the {ok:true,data} machine envelope with --json)
 *   stderr — progress/telemetry lines (quiet with --quiet) and the error envelope
 *
 * This is the droid exec convention: machine output is parseable on stdout, chatter never
 * pollutes it, and exit codes carry success/domain/usage.
 */

/** @param {NodeJS.WriteStream} stream */
export function makePrinter({ stdout, stderr }) {
  const write = (stream, text) => {
    stream.write(text.endsWith("\n") ? text : `${text}\n`);
  };
  return {
    /** Human result lines (suppressed in --json mode). */
    human(lines) {
      for (const line of lines) write(stdout, line);
    },
    /** Machine envelope (only in --json mode). */
    emit(data, extra = {}) {
      write(stdout, JSON.stringify({ ok: true, data, ...extra }, null, 2));
    },
    /** Progress/telemetry on stderr (suppressed with --quiet). */
    progress(message) {
      write(stderr, message);
    },
  };
}

/** Compact single-line rendering for detail values in human output. */
export function short(value, max = 160) {
  let text;
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") text = value;
  else text = JSON.stringify(value);
  const single = text.replace(/\s+/g, " ");
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

export function usd(value) {
  if (value === null || value === undefined) return "—";
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  return `$${num.toFixed(4)}`;
}

export function pad(label, width = 18) {
  return `${label}:`.padEnd(width);
}
