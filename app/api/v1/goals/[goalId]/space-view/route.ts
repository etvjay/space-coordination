import type { NextRequest } from "next/server";
import { getSpaceViewHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** GET /api/v1/goals/{goalId}/space-view — Space View projection (topology, coordination, metrics). */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return getSpaceViewHandler(request, goalId);
}
