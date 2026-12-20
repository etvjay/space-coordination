import type { NextRequest } from "next/server";
import { verifyEmailHandler } from "@/lib/api/account-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/auth/email/verify — consume an email verification token. */
export async function POST(request: NextRequest): Promise<Response> {
  return verifyEmailHandler(request);
}
