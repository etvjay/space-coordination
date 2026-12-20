import type { NextRequest } from "next/server";
import { signupHandler } from "@/lib/api/signup-handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/auth/signup — self-serve account creation.
 * Creates the Supabase Auth user (admin API, pre-confirmed email) and provisions one
 * personal organization + human principal. No tokens are returned; sign in afterwards.
 */
export async function POST(request: NextRequest): Promise<Response> {
  return signupHandler(request);
}
