import type { NextRequest } from "next/server";
import { demoRunHandler } from "@/lib/api/demo-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/**
 * POST /api/v1/goals/{goalId}/demo-run — public, budget-capped live demo execution.
 * Thin wrapper: all behaviour (auth-free public write, budget, idempotency) lives in
 * lib/api/demo-handlers.ts.
 */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return demoRunHandler(request, goalId);
}
