import type { PublicConfigSummary } from "@/lib/config";

/**
 * Renders the environment banner. In mock mode this is always
 * `MOCK MODE — no live backend configured`; in live mode it disappears only once the real
 * backend is wired (see lib/config.ts).
 */
export function ModeBanner({ config }: { config: PublicConfigSummary }) {
  if (!config.banner) return null;
  return (
    <div className="mock-banner" role="status" data-testid="mode-banner">
      {config.banner}
    </div>
  );
}
