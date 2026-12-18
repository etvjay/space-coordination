import type { NextRequest } from "next/server";
import { createMandateHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string; sourceSpaceId: string }>;
}

/** POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/mandates — issue a mandate. */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId, sourceSpaceId } = await context.params;
  return createMandateHandler(request, goalId, sourceSpaceId);
}
