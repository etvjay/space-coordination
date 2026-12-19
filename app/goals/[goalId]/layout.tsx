import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { GoalTabs } from "@/components/GoalTabs";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function GoalLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();
  const goal = await getStore().getGoal(goalId);
  if (!goal) notFound();

  const tone: StatusTone =
    goal.status === "completed" ? "ok" : goal.status === "draft" ? "neutral" : "active";

  return (
    <div>
      <div className="view-head">
        <h1>{goal.title}</h1>
        <span className="vh-sub">Goal space</span>
      </div>
      <div className="view-meta">
        <span className="vm-item">
          <StatusChip tone={tone}>{goal.status}</StatusChip>
        </span>
        <span className="badge-mono">criteria {goal.criteria_revision}</span>
        {goal.simulated ? (
          <span className="mock-tag">simulated — in-memory mock store</span>
        ) : null}
      </div>
      <GoalTabs goalId={goalId} />
      {children}
    </div>
  );
}
