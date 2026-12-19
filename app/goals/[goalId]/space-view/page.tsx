import Link from "next/link";
import { notFound } from "next/navigation";
import { SpaceViewPanel } from "@/components/SpaceViewPanel";
import type { SpaceViewTab } from "@/components/SpaceViewPanel";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

const TABS: readonly SpaceViewTab[] = ["topology", "trace", "health"];

export default async function SpaceViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ goalId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();
  const projection = await getStore().getSpaceView(goalId);
  if (!projection) notFound();

  const { tab } = await searchParams;
  const requested = Array.isArray(tab) ? tab[0] : tab;
  const initialTab: SpaceViewTab = TABS.find((candidate) => candidate === requested) ?? "topology";

  return (
    <div>
      <div className="view-head">
        <h1>Space View</h1>
        <span className="vh-sub">
          topology · trace · health — projection of the durable event ledger
        </span>
      </div>
      <p className="small muted">
        Projection from <code>GET /api/v1/goals/{goalId}/space-view</code>. The panel polls that
        endpoint every 2 seconds and shows the durable event cursor for reconnect catch-up.{" "}
        <Link className="link nw" href={`/view/${goalId}`}>
          Public read-only view
        </Link>
      </p>
      <SpaceViewPanel goalId={goalId} initial={projection} initialTab={initialTab} />
    </div>
  );
}
