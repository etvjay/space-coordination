import type { NextRequest } from "next/server";
import { forgotPasswordHandler } from "@/lib/api/account-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/auth/password/forgot — request a reset link. Always 202 for a well-formed
 * body (never confirms whether the address exists); email_delivery_configured reports
 * whether this deployment can actually send mail.
 */
export async function POST(request: NextRequest): Promise<Response> {
  return forgotPasswordHandler(request);
}
