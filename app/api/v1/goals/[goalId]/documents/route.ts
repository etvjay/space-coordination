import type { NextRequest } from "next/server";
import { uploadDocumentHandler, listDocumentsHandler } from "@/lib/api/document-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ goalId: string }>;
}

/** GET /api/v1/goals/{goalId}/documents — list documents for a Goal Space. */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return listDocumentsHandler(request, goalId);
}

/** POST /api/v1/goals/{goalId}/documents — multipart PDF upload (requires Idempotency-Key). */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { goalId } = await context.params;
  return uploadDocumentHandler(request, goalId);
}
