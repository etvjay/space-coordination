import type { NextRequest } from "next/server";
import { transitionTaskHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ taskId: string }>;
}

/** POST /api/v1/tasks/{taskId}/transition — move a task through the state machine (requires Idempotency-Key). */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { taskId } = await context.params;
  return transitionTaskHandler(request, taskId);
}
