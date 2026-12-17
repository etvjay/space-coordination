import type { NextRequest } from "next/server";
import { healthHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/health — process/build status only; never returns secret values. */
export async function GET(request: NextRequest): Promise<Response> {
  return healthHandler(request);
}
