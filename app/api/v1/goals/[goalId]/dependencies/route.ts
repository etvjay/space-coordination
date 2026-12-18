import type { NextRequest } from "next/server";
import { createDependencyHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** POST /api/v1/goals/{goalId}/dependencies — create a dependency between objects. */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return createDependencyHandler(request, goalId);
}
