import type { NextRequest } from "next/server";
import { sessionHandler } from "@/lib/api/account-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/auth/session — the signed-in account, capabilities, grants, verification state. */
export async function GET(request: NextRequest): Promise<Response> {
  return sessionHandler(request);
}
