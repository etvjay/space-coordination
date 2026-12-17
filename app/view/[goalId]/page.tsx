import Link from "next/link";
import { notFound } from "next/navigation";
import { MonoBadge } from "@/components/MonoBadge";
import { SpaceViewPanel } from "@/components/SpaceViewPanel";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Public guest Space View (doc 18 §7) — value before identity.
 *
 * A signed-out visitor gets the full inspectable surface: topology, trace,
 * health metrics with denominators, request identities and states. Nothing
 * valuable is gated behind login; identity is requested only at the moment an
 * action would record an accountable principal (acknowledge / respond / upload
 * / accept), where the panel renders sign-in action-gates instead of buttons.
 *
 * Data source is the same projection the member view uses — read server-side
 * here, then polled by the panel on the existing route. No new endpoint is
 * invented and no mutation is reachable from this page.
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
  // guard keeps the page honest if the projection disappears between the two reads.
  if (!projection) notFound();

  const mock = projection.simulated || projection.backend === "mock";
  const status = projection.goal.status;
  const tone: StatusTone = status === "completed" ? "ok" : status === "draft" ? "neutral" : "active";
  const frozen = status !== "draft";

  return (
    <div>
      <div className="view-head">
        <h1>{projection.goal.title}</h1>
        <span className="vh-sub">public Space View · read-only · no account required</span>
      </div>

      <div className="btn-row">
        <StatusChip tone={tone}>{status}</StatusChip>
        <MonoBadge title="goal id">{projection.goal.id}</MonoBadge>
        <MonoBadge title="criteria revision">
          rubric {projection.goal.criteria_revision} · {frozen ? "IMMUTABLE" : "draft"}
        </MonoBadge>
        {mock ? (
          <span className="mock-tag" data-testid="public-mock-tag">
            MOCK DATA
          </span>
        ) : null}
      </div>

      {mock ? (
        <div className="notice" data-testid="public-mock-notice">
          DEMO MOCK — this projection comes from the in-memory mock store: no live backend is
          configured, so every value on this page is fictional demonstration data, not live work.
        </div>
      ) : null}

      <p className="small muted">
        Everything on this page is inspectable without an account. Sign-in is requested only where
        an action would record who did it.
      </p>

      <SpaceViewPanel goalId={goalId} initial={projection} mode="guest" />

      <p className="small muted">
        Read-only projection: private drafts and member-only notes are not part of this
        projection. <Link href={`/goals/${goalId}`}>Open the member view →</Link>
      </p>
    </div>
  );
}
