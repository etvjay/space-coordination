import type { NextRequest } from "next/server";
import { issueRecoveryCodesHandler } from "@/lib/api/account-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/auth/recovery-codes — re-issue one-time recovery codes (session + password). */
export async function POST(request: NextRequest): Promise<Response> {
  return issueRecoveryCodesHandler(request);
}
