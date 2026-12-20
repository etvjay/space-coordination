import type { NextRequest } from "next/server";
import { getGoalPerformanceHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** GET /api/v1/goals/{goalId}/performance — per-agent and per-human activity and outcomes on this goal. */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return getGoalPerformanceHandler(request, goalId);
}
