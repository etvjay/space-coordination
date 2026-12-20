import type { NextRequest } from "next/server";
import { listRuntimesHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/runtimes — execution runtime adapters known to this deployment (secret-free). */
export async function GET(request: NextRequest): Promise<Response> {
  return listRuntimesHandler(request);
}
