import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDiskStorage,
  createSupabaseStorage,
  resolveDocumentStorage,
  storageNotConfiguredError,
  StorageError,
} from "../lib/storage";
import {
  buildDocumentObjectPath,
  buildDocumentStorageKey,
  storageBackendFromKey,
  storagePathFromKey,
  supabaseBucketFromKey,
} from "../lib/storage/keys";

const LIVE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://project-ref.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-placeholder",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-placeholder",
  FIREWORKS_API_KEY: "fireworks-placeholder",
  DATABASE_URL: "postgres://user:pass@localhost:5432/db",
};

const ORG = "00000000-0000-4000-8000-000000000001";
const GOAL = "00000000-0000-4000-8000-000000000100";
const SHA = "a".repeat(64);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("document storage keys", () => {
  it("builds content-addressed object paths and backend-prefixed keys", () => {
    expect(buildDocumentObjectPath(ORG, GOAL, SHA)).toBe(
      `${ORG}/goals/${GOAL}/documents/${SHA}.pdf`,
    );
    expect(buildDocumentStorageKey("supabase", { organizationId: ORG, goalId: GOAL, sha256: SHA, bucket: "docs" })).toBe(
      `supabase:docs/${ORG}/goals/${GOAL}/documents/${SHA}.pdf`,
    );
    expect(buildDocumentStorageKey("local_disk", { organizationId: ORG, goalId: GOAL, sha256: SHA })).toBe(
      `local-disk:${ORG}/goals/${GOAL}/documents/${SHA}.pdf`,
    );
    expect(buildDocumentStorageKey("mock_memory", { organizationId: ORG, goalId: GOAL, sha256: SHA })).toBe(
      `mock-memory:${ORG}/goals/${GOAL}/documents/${SHA}.pdf`,
    );
    expect(storageBackendFromKey(`supabase:docs/${ORG}/x.pdf`)).toBe("supabase");
    expect(storageBackendFromKey(`local-disk:${ORG}/x.pdf`)).toBe("local_disk");
    expect(storageBackendFromKey(`mock-memory:${ORG}/x.pdf`)).toBe("mock_memory");
    expect(storageBackendFromKey("unprefixed")).toBe("unknown");
    expect(storagePathFromKey(`supabase:docs/${ORG}/x.pdf`)).toBe(`${ORG}/x.pdf`);
    expect(supabaseBucketFromKey(`supabase:docs/${ORG}/x.pdf`)).toBe("docs");
  });
});

describe("document storage resolution", () => {
  it("uses simulated in-memory storage in mock mode", async () => {
    const storage = resolveDocumentStorage({});
    expect(storage?.backend).toBe("mock_memory");
    expect(storage?.simulated).toBe(true);
    const key = `mock-memory:${ORG}/goals/${GOAL}/documents/${SHA}.pdf`;
    await storage?.put(key, new Uint8Array([1, 2, 3]), "application/pdf");
    expect(Array.from((await storage?.get(key)) ?? [])).toEqual([1, 2, 3]);
  });

  it("fails honestly when live mode has no storage configured", () => {
    expect(resolveDocumentStorage(LIVE_ENV)).toBeNull();
    const error = storageNotConfiguredError();
    expect(error).toBeInstanceOf(StorageError);
    expect(error.code).toBe("STORAGE_NOT_CONFIGURED");
    expect(error.httpStatus).toBe(503);
    expect(error.message).toMatch(/SPACECOORD_DOCUMENT_DIR/);
  });

  it("prefers Supabase Storage when url, service key and bucket are configured", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      if ((init?.method ?? "GET") === "GET") {
        return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };
    const storage = resolveDocumentStorage(
      {
        ...LIVE_ENV,
        SUPABASE_STORAGE_BUCKET: "spacecoord-documents",
        SPACECOORD_DOCUMENT_DIR: "/should/not/be/used",
      },
      { fetchImpl: fakeFetch },
    );
    expect(storage?.backend).toBe("supabase");
    expect(storage?.simulated).toBe(false);
    const key = buildDocumentStorageKey("supabase", {
      organizationId: ORG,
      goalId: GOAL,
      sha256: SHA,
      bucket: "spacecoord-documents",
    });
    await storage?.put(key, new Uint8Array([1, 2]), "application/pdf");
    expect(calls[0]?.url).toBe(
      `https://project-ref.supabase.co/storage/v1/object/spacecoord-documents/${ORG}/goals/${GOAL}/documents/${SHA}.pdf`,
    );
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer service-role-placeholder");
    expect(headers.apikey).toBe("service-role-placeholder");
    expect(headers["x-upsert"]).toBe("true");
    expect(calls[0]?.init.method).toBe("POST");

    const bytes = await storage?.get(key);
    expect(Array.from(bytes ?? [])).toEqual([9, 8, 7]);
    expect(calls[1]?.init.method).toBe("GET");
  });

  it("returns null for a missing Supabase object (404)", async () => {
    const storage = createSupabaseStorage({
      url: "https://project-ref.supabase.co",
      serviceKey: "service-role-placeholder",
      bucket: "docs",
      fetchImpl: async () => new Response("not found", { status: 404 }),
    });
    expect(await storage.get(`supabase:docs/${ORG}/x.pdf`)).toBeNull();
  });

  it("falls back to the labelled local-disk backend when SPACECOORD_DOCUMENT_DIR is set", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spacecoord-doc-storage-"));
    tempDirs.push(dir);
    const storage = resolveDocumentStorage({
      ...LIVE_ENV,
      SPACECOORD_DOCUMENT_DIR: dir,
    });
    expect(storage?.backend).toBe("local_disk");
    expect(storage?.simulated).toBe(false);
    const key = buildDocumentStorageKey("local_disk", {
      organizationId: ORG,
      goalId: GOAL,
      sha256: SHA,
    });
    expect(storageBackendFromKey(key)).toBe("local_disk");
    await storage?.put(key, new Uint8Array([4, 5, 6]), "application/pdf");
    expect(Array.from((await storage?.get(key)) ?? [])).toEqual([4, 5, 6]);
    expect(await storage?.get(`local-disk:${ORG}/missing.pdf`)).toBeNull();
  });

  it("rejects path traversal in disk storage keys", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spacecoord-doc-storage-"));
    tempDirs.push(dir);
    const storage = createDiskStorage(dir);
    await expect(
      storage.put("local-disk:../../escape.pdf", new Uint8Array([1]), "application/pdf"),
    ).rejects.toMatchObject({ code: "STORAGE_WRITE_FAILED" });
    expect(await storage.get("local-disk:../../escape.pdf")).toBeNull();
  });
});
