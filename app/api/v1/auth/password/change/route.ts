import type { NextRequest } from "next/server";
import { changePasswordHandler } from "@/lib/api/account-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/auth/password/change — change the signed-in account's password. */
export async function POST(request: NextRequest): Promise<Response> {
  return changePasswordHandler(request);
}
