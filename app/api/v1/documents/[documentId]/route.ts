import type { NextRequest } from "next/server";
import { getDocumentHandler } from "@/lib/api/document-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ documentId: string }>;
}

/** GET /api/v1/documents/{documentId} — read a document and its extracted page text. */
export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  const { documentId } = await context.params;
  return getDocumentHandler(request, documentId);
}
