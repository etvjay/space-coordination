import type { NextRequest } from "next/server";
import { createCoordinationRequestHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/coordination-requests — open a cross-space coordination request. */
export async function POST(request: NextRequest): Promise<Response> {
  return createCoordinationRequestHandler(request);
}
