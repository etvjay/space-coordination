import type { NextRequest } from "next/server";
import { runVerificationHandler } from "@/lib/api/execution-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ versionId: string }>;
}

/**
 * POST /api/v1/artifact-versions/{versionId}/verification-runs — run the deterministic
 * check set against the stored evidence and record a verification_run. Verification records
 * check outcomes only; it NEVER sets acceptance (docs/implementation/17 §7).
 */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { versionId } = await context.params;
  return runVerificationHandler(request, versionId);
}
