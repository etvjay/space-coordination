/**
 * Storage key conventions for documents.
 *
 * Keys are prefixed with the backend that holds the bytes so every document record says
 * honestly where its content lives:
 *   supabase:<bucket>/<org>/goals/<goal>/documents/<sha256>.pdf
 *   local-disk:<org>/goals/<goal>/documents/<sha256>.pdf      (labelled demo fallback)
 *   mock-memory:<org>/goals/<goal>/documents/<sha256>.pdf     (simulated, tests/dev)
 *
 * The path is content-addressed per goal, which makes re-uploading the same bytes to the
 * same Goal Space idempotent (same document row, same object key).
 */

import type { DocumentStorageBackend } from "../store/types";

export function buildDocumentObjectPath(
  organizationId: string,
  goalId: string,
  sha256: string,
): string {
  return `${organizationId}/goals/${goalId}/documents/${sha256}.pdf`;
}

export function buildDocumentStorageKey(
  backend: Exclude<DocumentStorageBackend, "unknown">,
  args: { organizationId: string; goalId: string; sha256: string; bucket?: string | null },
): string {
  const objectPath = buildDocumentObjectPath(args.organizationId, args.goalId, args.sha256);
  if (backend === "supabase") {
    const bucket = args.bucket && args.bucket.trim() !== "" ? args.bucket.trim() : "documents";
    return `supabase:${bucket}/${objectPath}`;
  }
  return `${backend === "local_disk" ? "local-disk" : "mock-memory"}:${objectPath}`;
}

export function storageBackendFromKey(key: string): DocumentStorageBackend {
  if (key.startsWith("supabase:")) return "supabase";
  if (key.startsWith("local-disk:")) return "local_disk";
  if (key.startsWith("mock-memory:")) return "mock_memory";
  return "unknown";
}

/** Returns the path portion of a key (without the backend prefix and, for supabase, bucket). */
export function storagePathFromKey(key: string): string {
  if (key.startsWith("supabase:")) {
    const rest = key.slice("supabase:".length);
    const slash = rest.indexOf("/");
    return slash === -1 ? "" : rest.slice(slash + 1);
  }
  const colon = key.indexOf(":");
  return colon === -1 ? key : key.slice(colon + 1);
}

/** Returns the bucket portion of a supabase key, if present. */
export function supabaseBucketFromKey(key: string): string | null {
  if (!key.startsWith("supabase:")) return null;
  const rest = key.slice("supabase:".length);
  const slash = rest.indexOf("/");
  return slash === -1 ? rest : rest.slice(0, slash);
}
