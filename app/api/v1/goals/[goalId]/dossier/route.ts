import type { NextRequest } from "next/server";
import {
  assembleDecisionDossierHandler,
  getDecisionDossierHandler,
} from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** GET /api/v1/goals/{goalId}/dossier — latest assembled decision dossier (public read). */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return getDecisionDossierHandler(request, goalId);
}

/** POST /api/v1/goals/{goalId}/dossier — assemble the decision dossier from accepted versions only (requires Idempotency-Key). */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return assembleDecisionDossierHandler(request, goalId);
}
