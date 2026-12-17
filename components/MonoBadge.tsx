import type { ReactNode } from "react";

/**
 * Monospace badge for machine identity (doc 18 §1.1): ids, hashes, versions,
 * trace ids, event cursors. `variant="superseded"` renders the dashed, dimmed
 * treatment used for a superseded version; "cursor" uses the event-cursor accent.
 */
export function MonoBadge({
  children,
  title,
  variant = "default",
}: {
  children: ReactNode;
  title?: string;
  variant?: "default" | "superseded" | "cursor";
}) {
  const className =
    variant === "superseded"
      ? "badge-mono supp"
      : variant === "cursor"
        ? "badge-mono cursor"
        : "badge-mono";
  return (
    <span className={className} title={title}>
      {children}
    </span>
  );
}
