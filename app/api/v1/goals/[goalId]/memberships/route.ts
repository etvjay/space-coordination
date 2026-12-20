import type { NextRequest } from "next/server";
import { grantMembershipHandler, listMembershipsHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** GET /api/v1/goals/{goalId}/memberships — the Goal Space roster (tenant-scoped read). */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return listMembershipsHandler(request, goalId);
}

/** POST /api/v1/goals/{goalId}/memberships — grant a goal-wide or Source-Space-scoped role. */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return grantMembershipHandler(request, goalId);
}
