import type { NextRequest } from "next/server";
import { listEventsHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** GET /api/v1/goals/{goalId}/events?after=<event_seq>&limit=<n> — durable event catch-up. */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return listEventsHandler(request, goalId);
}
