import type { NextRequest } from "next/server";
import { runSupportAssessmentHandler } from "@/lib/api/execution-handlers";
import { listSupportAssessmentsHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ versionId: string }>;
}

/**
 * POST /api/v1/artifact-versions/{versionId}/support-assessments — advisory, model-assisted
 * check of whether each quoted passage supports its criterion. Recorded in
 * advisory_assessments, never in verification_runs; never changes verification; never accepts.
 */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { versionId } = await context.params;
  return runSupportAssessmentHandler(request, versionId);
}

/** GET — advisory assessments for this version, newest first. */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { versionId } = await context.params;
  return listSupportAssessmentsHandler(request, versionId);
}
