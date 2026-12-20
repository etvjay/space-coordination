import type { NextRequest } from "next/server";
import { resendVerificationHandler } from "@/lib/api/account-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/auth/email/resend — send a fresh verification link to the signed-in account. */
export async function POST(request: NextRequest): Promise<Response> {
  return resendVerificationHandler(request);
}
