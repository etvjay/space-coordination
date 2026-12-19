import type { ReactNode } from "react";

/**
 * Diagnosis banner (SC-15, doc 05 §6, doc 18 §2.3): a rule-based statement of
 * what is blocking the goal — severity, affected objects (mono ids), since-time,
 * last event, recommended action. No ETA is ever fabricated.
 *
 * tone "waiting"  → something is blocked or awaiting input (amber light)
 * tone "resolved" → the block cleared / no open blockers (green light)
 * tone "failed"   → explicit failure state (red light)
 *
 * `loud` is the BLOCKED case: the single loudest element on the page.
 */
export type DiagnosisTone = "waiting" | "resolved" | "failed";

export interface DiagnosisBannerProps {
  tone: DiagnosisTone;
  severity: string;
  children: ReactNode;
  meta: string;
  action?: string | null;
  /** `loud` is the BLOCKED case: the single loudest element on the page. */
  loud?: boolean;
}

const TONE_LIGHT: Record<DiagnosisTone, string> = {
  waiting: "waiting",
  resolved: "ok",
  failed: "failed",
};

export function DiagnosisBanner({
  tone,
  severity,
  children,
  meta,
  action,
  loud = false,
}: DiagnosisBannerProps) {
  const className = [
    "diagnosis",
    tone === "waiting" ? "" : ` ${tone}`,
    loud ? " loud" : "",
  ]
    .join("")
    .trim();
  return (
    <div className={className} role="status">
      <span className={`light is-${TONE_LIGHT[tone]}`} aria-hidden="true" />
      <div>
        <div className="d-sev">{severity}</div>
        <div className="d-body">{children}</div>
        <div className="d-meta">{meta}</div>
        {action ? <div className="d-action">{action}</div> : null}
      </div>
    </div>
  );
}
