import type { NextRequest } from "next/server";
import { startExecutionHandler } from "@/lib/api/execution-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{
    goalId: string;
    sourceSpaceId: string;
    taskId: string;
  }>;
}

/**
 * POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks/{taskId}/executions —
 * start a Due Diligence execution (inline demo path, idempotency-keyed, ≤60 s budget).
 * See docs/implementation/17 §5–§6 for the route contract and the inline-execution disclosure.
 */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId, sourceSpaceId, taskId } = await context.params;
  return startExecutionHandler(request, goalId, sourceSpaceId, taskId);
}
