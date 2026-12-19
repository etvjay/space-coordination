import type { ReactNode } from "react";

/**
 * Status label — the instrument light plus the word.
 *
 * The light is the product's one signature: a 7px flat dot, semantically
 * coloured, never the only carrier of meaning (the word is always there).
 *
 * neutral = draft / ready / idle      active  = in progress (never a health claim)
 * waiting = at risk / needs input     failed  = rejected / blocked by failure
 * ok      = verified / accepted / resolved (terminal success only)
 */
export type StatusTone = "neutral" | "active" | "waiting" | "failed" | "ok";

export function StatusChip({
  tone,
  children,
  title,
  pulse = false,
}: {
  tone: StatusTone;
  children: ReactNode;
  title?: string;
  /** True for a state happening right now (e.g. an execution `running`):
   *  the light pulses once — a state change, never looping decoration. */
  pulse?: boolean;
}) {
  return (
    <span className={`status is-${tone}`} title={title}>
      <span className={`light is-${tone}${pulse ? " pulse" : ""}`} aria-hidden="true" />
      {children}
    </span>
  );
}
