import type { NextRequest } from "next/server";
import { createTaskHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string; sourceSpaceId: string }>;
}

/** POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks — create a task. */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId, sourceSpaceId } = await context.params;
  return createTaskHandler(request, goalId, sourceSpaceId);
}
