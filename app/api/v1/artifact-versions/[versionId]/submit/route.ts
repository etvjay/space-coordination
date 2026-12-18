import type { NextRequest } from "next/server";
import { submitArtifactVersionHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ versionId: string }>;
}

/** POST /api/v1/artifact-versions/{versionId}/submit — submit a draft artifact version. */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { versionId } = await context.params;
  return submitArtifactVersionHandler(request, versionId);
}
