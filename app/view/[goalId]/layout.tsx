import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Segment layout for the public guest Space View.
 *
 * The existence check lives here rather than in the page so that an unknown or
 * malformed public link answers a real 404 (doc 03 §5: invisible objects are
 * 404, not 403) instead of a streamed 200. The 404 body is the segment's
 * `not-found.tsx` — the public-link explainer.
 */
export default async function PublicSpaceViewLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();
  const projection = await getStore().getSpaceView(goalId);
  if (!projection) notFound();
  return <>{children}</>;
}
