/**
 * Private document byte storage resolution.
 *
 * Backends (chosen from env, in this order):
 *   1. mock mode            -> in-memory, clearly simulated (`mock_memory`)
 *   2. Supabase Storage     -> when NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY +
 *                              SUPABASE_STORAGE_BUCKET are set (`supabase`, private bucket)
 *   3. Local disk fallback  -> when SPACECOORD_DOCUMENT_DIR is set (`local_disk`); explicitly
 *                              labelled as a demo fallback via the storage_key prefix and the
 *                              document record's `storage_backend` field
 *   4. none                 -> resolveDocumentStorage returns null; upload answers 503
 *                              STORAGE_NOT_CONFIGURED (no silent fake success)
 *
 * Supabase Storage is accessed over its REST API with the service-role key server-side only.
 * The key is never sent to the browser and never included in errors or logs.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getConfig } from "../config";
import {
  storagePathFromKey,
  supabaseBucketFromKey,
} from "./keys";
import type { DocumentStorageBackend } from "../store/types";

export type StorageErrorCode =
  | "STORAGE_NOT_CONFIGURED"
  | "STORAGE_WRITE_FAILED"
  | "STORAGE_READ_FAILED";

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly httpStatus: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: StorageErrorCode,
    message: string,
    httpStatus: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export interface DocumentStorage {
  readonly backend: Exclude<DocumentStorageBackend, "unknown">;
  readonly simulated: boolean;
  put(storageKey: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(storageKey: string): Promise<Uint8Array | null>;
}

function readTrim(
  env: Record<string, string | undefined>,
  name: string,
): string | null {
  const raw = env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

// ---------------------------------------------------------------------------
// Mock in-memory storage (mock mode only; simulated: true)
// ---------------------------------------------------------------------------

const MOCK_STORAGE_KEY = Symbol.for("spacecoord.mockDocumentStorage.v1");

function getMockMap(): Map<string, Uint8Array> {
  const holder = globalThis as unknown as Record<symbol, Map<string, Uint8Array> | undefined>;
  let map = holder[MOCK_STORAGE_KEY];
  if (!(map instanceof Map)) {
    map = new Map<string, Uint8Array>();
    holder[MOCK_STORAGE_KEY] = map;
  }
  return map;
}

export function resetMockDocumentStorage(): void {
  getMockMap().clear();
}

function createMockStorage(): DocumentStorage {
  return {
    backend: "mock_memory",
    simulated: true,
    async put(storageKey, bytes) {
      getMockMap().set(storageKey, new Uint8Array(bytes));
    },
    async get(storageKey) {
      const value = getMockMap().get(storageKey);
      return value ? new Uint8Array(value) : null;
    },
  };
}

let mockStorageSingleton: DocumentStorage | null = null;
function getMockStorage(): DocumentStorage {
  if (!mockStorageSingleton) mockStorageSingleton = createMockStorage();
  return mockStorageSingleton;
}

// ---------------------------------------------------------------------------
// Supabase Storage (REST, service-role key, server-side only)
// ---------------------------------------------------------------------------

export interface SupabaseStorageOptions {
  url: string;
  serviceKey: string;
  bucket: string;
  fetchImpl?: typeof fetch;
}

function encodeObjectPath(objectPath: string): string {
  return objectPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function createSupabaseStorage(options: SupabaseStorageOptions): DocumentStorage {
  const baseUrl = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const configuredBucket = options.bucket;

  function objectUrl(bucket: string, objectPath: string): string {
    return `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`;
  }

  return {
    backend: "supabase",
    simulated: false,
    async put(storageKey, bytes, contentType) {
      const bucket = supabaseBucketFromKey(storageKey) ?? configuredBucket;
      const objectPath = storagePathFromKey(storageKey);
      if (objectPath === "") {
        throw new StorageError("STORAGE_WRITE_FAILED", "Invalid storage key.", 502);
      }
      let response: Response;
      try {
        response = await fetchImpl(objectUrl(bucket, objectPath), {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.serviceKey}`,
            apikey: options.serviceKey,
            "content-type": contentType,
            "x-upsert": "true",
            "cache-control": "no-store",
          },
          body: bytes as unknown as BodyInit,
        });
      } catch {
        throw new StorageError(
          "STORAGE_WRITE_FAILED",
          "Supabase Storage could not be reached.",
          502,
          { backend: "supabase" },
        );
      }
      if (!response.ok) {
        throw new StorageError(
          "STORAGE_WRITE_FAILED",
          "Supabase Storage rejected the upload.",
          502,
          { backend: "supabase", upstream_status: response.status },
        );
      }
    },
    async get(storageKey) {
      const bucket = supabaseBucketFromKey(storageKey) ?? configuredBucket;
      const objectPath = storagePathFromKey(storageKey);
      if (objectPath === "") return null;
      let response: Response;
      try {
        response = await fetchImpl(objectUrl(bucket, objectPath), {
          method: "GET",
          headers: {
            authorization: `Bearer ${options.serviceKey}`,
            apikey: options.serviceKey,
            "cache-control": "no-store",
          },
        });
      } catch {
        throw new StorageError(
          "STORAGE_READ_FAILED",
          "Supabase Storage could not be reached.",
          502,
          { backend: "supabase" },
        );
      }
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new StorageError(
          "STORAGE_READ_FAILED",
          "Supabase Storage rejected the read.",
          502,
          { backend: "supabase", upstream_status: response.status },
        );
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

// ---------------------------------------------------------------------------
// Labelled local-disk demo fallback
// ---------------------------------------------------------------------------

function safeResolveUnderRoot(root: string, relative: string): string {
  const normalized = relative.replace(/\\/g, "/");
  if (
    normalized === "" ||
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    normalized.split("/").includes("..")
  ) {
    throw new StorageError("STORAGE_WRITE_FAILED", "Invalid storage path.", 502);
  }
  const rootResolved = path.resolve(root);
  const target = path.resolve(rootResolved, normalized);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    throw new StorageError("STORAGE_WRITE_FAILED", "Invalid storage path.", 502);
  }
  return target;
}

export function createDiskStorage(rootDir: string): DocumentStorage {
  return {
    backend: "local_disk",
    simulated: false,
    async put(storageKey, bytes) {
      const relative = storagePathFromKey(storageKey);
      let target: string;
      try {
        target = safeResolveUnderRoot(rootDir, relative);
      } catch {
        throw new StorageError("STORAGE_WRITE_FAILED", "Invalid storage key.", 502);
      }
      try {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
      } catch {
        throw new StorageError(
          "STORAGE_WRITE_FAILED",
          "Local disk document storage could not write the file.",
          502,
          { backend: "local_disk" },
        );
      }
    },
    async get(storageKey) {
      const relative = storagePathFromKey(storageKey);
      let target: string;
      try {
        target = safeResolveUnderRoot(rootDir, relative);
      } catch {
        return null;
      }
      try {
        const buffer = await readFile(target);
        return new Uint8Array(buffer);
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return null;
        throw new StorageError(
          "STORAGE_READ_FAILED",
          "Local disk document storage could not read the file.",
          502,
          { backend: "local_disk" },
        );
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Env-driven resolution
// ---------------------------------------------------------------------------

export interface ResolveStorageOptions {
  fetchImpl?: typeof fetch;
  /** Test hook: treat the env as live even if other required vars are absent. */
  forceLive?: boolean;
}

export function resolveDocumentStorage(
  env: Record<string, string | undefined> = process.env,
  options: ResolveStorageOptions = {},
): DocumentStorage | null {
  const config = getConfig(env);
  const isMock = options.forceLive ? false : config.isMock;
  if (isMock) {
    return getMockStorage();
  }

  const supabaseUrl = config.supabaseUrl;
  const serviceKey = readTrim(env, "SUPABASE_SERVICE_ROLE_KEY");
  const bucket = config.supabaseStorageBucket;
  if (supabaseUrl && serviceKey && bucket) {
    return createSupabaseStorage({
      url: supabaseUrl,
      serviceKey,
      bucket,
      fetchImpl: options.fetchImpl,
    });
  }
  if (config.documentStorageDir) {
    return createDiskStorage(config.documentStorageDir);
  }
  return null;
}

export function storageNotConfiguredError(): StorageError {
  return new StorageError(
    "STORAGE_NOT_CONFIGURED",
    "Document storage is not configured. Set NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_STORAGE_BUCKET for Supabase Storage, or set SPACECOORD_DOCUMENT_DIR for the labelled local-disk demo fallback.",
    503,
    { backend: "none" },
  );
}
