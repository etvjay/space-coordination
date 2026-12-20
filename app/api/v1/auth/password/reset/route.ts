import type { NextRequest } from "next/server";
import { resetPasswordHandler } from "@/lib/api/account-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/auth/password/reset — set a new password with either an emailed token
 * ({token, password}) or a one-time recovery code ({email, recovery_code, password}).
 */
export async function POST(request: NextRequest): Promise<Response> {
  return resetPasswordHandler(request);
}
