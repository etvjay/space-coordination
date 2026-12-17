import type { NextRequest } from "next/server";
import { recordAcceptanceHandler } from "@/lib/api/execution-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ versionId: string }>;
}

/**
 * POST /api/v1/artifact-versions/{versionId}/acceptance — record a human acceptance decision
 * on a submitted version with reason + verification_run reference. Agent principals are
 * rejected with 403 ACCEPTANCE_REVIEWER_NOT_HUMAN before the database trigger runs
 * (docs/implementation/17 §8).
 */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { versionId } = await context.params;
  return recordAcceptanceHandler(request, versionId);
}
