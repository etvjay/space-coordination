import type { NextRequest } from "next/server";
import { createAgentHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** POST /api/v1/goals/{goalId}/agents — create an agent principal in the caller's organization. */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return createAgentHandler(request, goalId);
}
