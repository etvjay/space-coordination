import { notFound } from "next/navigation";
import { SpaceViewPanel } from "@/components/SpaceViewPanel";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function SpaceViewPage({
  params,
}: {
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();
  const projection = await getStore().getSpaceView(goalId);
  if (!projection) notFound();

  return (
    <div>
      <p className="small muted">
        Space View projection from <code>GET /api/v1/goals/{goalId}/space-view</code>. The
        panel polls that endpoint every 2 seconds and shows the durable event cursor for
        reconnect catch-up.
      </p>
      <SpaceViewPanel goalId={goalId} initial={projection} />
    </div>
  );
}
