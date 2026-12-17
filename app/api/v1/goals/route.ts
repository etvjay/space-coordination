import type { NextRequest } from "next/server";
import { createGoalHandler } from "@/lib/api/handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/v1/goals — create a Goal Space (requires Idempotency-Key). */
export async function POST(request: NextRequest): Promise<Response> {
  return createGoalHandler(request);
}
