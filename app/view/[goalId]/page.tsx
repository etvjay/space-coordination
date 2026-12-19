import Link from "next/link";
import { notFound } from "next/navigation";
import { IdChip } from "@/components/IdChip";
import { SpaceViewPanel } from "@/components/SpaceViewPanel";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Public guest Space View — value before identity.
 *
 * A signed-out visitor gets the full inspectable surface: agent activity,
 * topology, trace, health metrics with denominators, request identities and
 * states. Nothing valuable is gated behind login; identity is requested only
 * at the moment an action would record an accountable principal (acknowledge
 * / respond / upload / accept), where the panel renders sign-in action-gates
 * instead of buttons.
 *
 * "Public, read-only" is a small quiet chip beside the title — one
 * explanation, not three banners. Data source is the same projection the
 * member view uses: read server-side here, then polled by the panel.
 */
export default async function PublicSpaceViewPage({
  params,
}: {
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();
  const projection = await getStore().getSpaceView(goalId);
  // The segment layout already answers 404 with the public-link explainer; this
  // guard keeps the page honest if the projection disappears between the reads.
  if (!projection) notFound();

  const mock = projection.simulated || projection.backend === "mock";
  const status = projection.goal.status;
  const tone: StatusTone = status === "completed" ? "ok" : status === "draft" ? "neutral" : "active";
  const frozen = status !== "draft";

  return (
    <div>
      <div className="view-head">
        <h1>{projection.goal.title}</h1>
        <span
          className="quiet-chip"
          data-testid="readonly-chip"
          title="Open to any visitor without an account. Sign-in is requested only for actions that record who did them; private drafts and member-only notes are not part of this projection."
        >
          public · read-only
        </span>
        {mock ? (
          <span className="mock-tag" data-testid="public-mock-tag">
            MOCK DATA
          </span>
        ) : null}
      </div>

      <div className="btn-row">
        <StatusChip tone={tone}>{status}</StatusChip>
        <span
          className="badge-mono"
          title={
            frozen
              ? "criteria revision is frozen once the goal is activated"
              : "criteria revision while the goal is still a draft"
          }
        >
          rubric {projection.goal.criteria_revision} · {frozen ? "IMMUTABLE" : "draft"}
        </span>
        <IdChip id={projection.goal.id} label="goal id" />
      </div>

      {mock ? (
        <div className="notice" data-testid="public-mock-notice">
          DEMO MOCK — this projection comes from the in-memory mock store: no live backend is
          configured, so every value on this page is fictional demonstration data, not live work.
        </div>
      ) : null}

      <SpaceViewPanel goalId={goalId} initial={projection} mode="guest" />

      <p className="small muted">
        Private drafts and member-only notes are not part of this projection.{" "}
        <Link href={`/goals/${goalId}`}>Open the member view →</Link>
      </p>
    </div>
  );
}
