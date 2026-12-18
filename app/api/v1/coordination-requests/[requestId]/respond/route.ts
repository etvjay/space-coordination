import type { NextRequest } from "next/server";
import { respondCoordinationRequestHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ requestId: string }>;
}

/** POST /api/v1/coordination-requests/{requestId}/respond — respond with note/artifact. */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { requestId } = await context.params;
  return respondCoordinationRequestHandler(request, requestId);
}
