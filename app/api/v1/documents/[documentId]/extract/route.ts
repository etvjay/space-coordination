import type { NextRequest } from "next/server";
import { extractDocumentHandler } from "@/lib/api/document-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ documentId: string }>;
}

/** POST /api/v1/documents/{documentId}/extract — extract page text (idempotent). */
export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  const { documentId } = await context.params;
  return extractDocumentHandler(request, documentId);
}
