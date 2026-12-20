import type { NextRequest } from "next/server";
import { revokeMembershipHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ membershipId: string }>;
}

/** POST /api/v1/memberships/{membershipId}/revoke — revoke a membership (scope-checked). */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { membershipId } = await context.params;
  return revokeMembershipHandler(request, membershipId);
}
