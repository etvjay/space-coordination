import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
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

  return (
    <div>
      <div className="small muted">Goal Space</div>
      <h1>{goal.title}</h1>
      <div className="small">
        <span className="badge">{goal.status}</span>{" "}
        <span className="badge">criteria {goal.criteria_revision}</span>{" "}
        {goal.simulated ? (
          <span className="badge warn">simulated — in-memory mock store</span>
        ) : null}
      </div>
      <nav className="tabs">
        <Link href={`/goals/${goalId}`}>Goal</Link>
        <Link href={`/goals/${goalId}/space-view`}>Space View</Link>
        <Link href={`/goals/${goalId}/events`}>Events</Link>
      </nav>
      {children}
    </div>
  );
}
