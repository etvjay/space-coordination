import type { ReactNode } from "react";

/**
 * Status chip (doc 18 §1.3, doc 10 §4). State is never communicated by colour
 * alone: every chip carries a glyph and a word.
 *
 * neutral = draft / ready / idle      active  = in progress (never a health claim)
 * waiting = at risk / needs input     failed  = rejected / blocked by failure
 * ok      = verified / accepted / resolved (terminal success only)
 */
export type StatusTone = "neutral" | "active" | "waiting" | "failed" | "ok";

export const STATUS_GLYPHS: Record<StatusTone, string> = {
  neutral: "○",
  active: "▶",
  waiting: "◆",
  failed: "■",
  ok: "●",
};

export function StatusChip({
  tone,
  children,
  title,
}: {
  tone: StatusTone;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`chip ${tone}`} title={title}>
      <span className="glyph" aria-hidden="true">
        {STATUS_GLYPHS[tone]}
      </span>
      {children}
    </span>
  );
}
