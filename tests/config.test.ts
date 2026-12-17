import { describe, expect, it } from "vitest";
import {
  MOCK_MODE_BANNER,
  getConfig,
  publicConfigSummary,
} from "../lib/config";

const FULL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co/",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-placeholder-not-a-secret",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-placeholder-not-a-secret",
  FIREWORKS_API_KEY: "fireworks-placeholder-not-a-secret",
  DATABASE_URL: "postgres://spacecoord:placeholder@db.example.supabase.co:5432/postgres",
};

describe("getConfig", () => {
  it("degrades to MOCK mode with zero env vars and names what is missing", () => {
    const config = getConfig({});
    expect(config.mode).toBe("mock");
    expect(config.isMock).toBe(true);
    expect(config.banner).toBe(MOCK_MODE_BANNER);
    expect(MOCK_MODE_BANNER).toBe("MOCK MODE — no live backend configured");
    expect(config.missingForLive).toEqual([
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      "FIREWORKS_API_KEY",
      "DATABASE_URL",
    ]);
    expect(config.liveBackendReady).toBe(false);
  });

  it("applies documented defaults", () => {
    const config = getConfig({});
    expect(config.fireworksModel).toBe("auto");
    expect(config.fireworksBaseUrl).toBe("https://api.fireworks.ai/inference/v1");
    expect(config.appUrl).toBe("http://localhost:3000");
    expect(config.fireworksKeyConfigured).toBe(false);
    expect(config.supabaseServiceRoleConfigured).toBe(false);
  });

  it("leaves mock mode only when every required variable is present", () => {
    const config = getConfig(FULL_ENV);
    expect(config.mode).toBe("live");
    expect(config.isMock).toBe(false);
    expect(config.missingForLive).toEqual([]);
    // Phase 2: the Postgres-backed store is wired, so a fully configured live env has no banner.
    expect(config.liveBackendReady).toBe(true);
    expect(config.banner).toBeNull();
    expect(config.databaseUrlConfigured).toBe(true);
    expect(config.storageConfigured).toBe(false);
  });

  it("stays in mock mode when DATABASE_URL is missing", () => {
    const { DATABASE_URL: _omit, ...withoutDb } = FULL_ENV;
    const config = getConfig(withoutDb);
    expect(config.mode).toBe("mock");
    expect(config.missingForLive).toEqual(["DATABASE_URL"]);
    expect(config.databaseUrlConfigured).toBe(false);
  });

  it("reports storage configuration without exposing values", () => {
    const withBucket = getConfig({
      ...FULL_ENV,
      SUPABASE_STORAGE_BUCKET: "spacecoord-documents",
    });
    expect(withBucket.storageConfigured).toBe(true);
    expect(withBucket.supabaseStorageBucket).toBe("spacecoord-documents");
    expect(JSON.stringify(withBucket)).not.toContain(FULL_ENV.SUPABASE_SERVICE_ROLE_KEY);
    expect(JSON.stringify(withBucket)).not.toContain(FULL_ENV.DATABASE_URL);

    const withDisk = getConfig({
      ...FULL_ENV,
      SPACECOORD_DOCUMENT_DIR: "/tmp/spacecoord-documents",
    });
    expect(withDisk.storageConfigured).toBe(true);
    expect(withDisk.documentStorageDir).toBe("/tmp/spacecoord-documents");
  });

  it("stays in mock mode when a single required variable is blank", () => {
    const config = getConfig({ ...FULL_ENV, FIREWORKS_API_KEY: "   " });
    expect(config.mode).toBe("mock");
    expect(config.missingForLive).toEqual(["FIREWORKS_API_KEY"]);
  });

  it("can be forced into mock mode even with full credentials", () => {
    const config = getConfig({ ...FULL_ENV, SPACECOORD_MODE: "mock" });
    expect(config.mode).toBe("mock");
    expect(config.banner).toBe(MOCK_MODE_BANNER);
  });

  it("never exposes secret values", () => {
    const config = getConfig(FULL_ENV);
    const serialized = JSON.stringify(config);
    expect(serialized).not.toContain(FULL_ENV.SUPABASE_SERVICE_ROLE_KEY);
    expect(serialized).not.toContain(FULL_ENV.FIREWORKS_API_KEY);
    expect(serialized).not.toContain(FULL_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    expect(config.supabaseAnonKeyConfigured).toBe(true);
    expect(config.supabaseServiceRoleConfigured).toBe(true);
    expect(config.fireworksKeyConfigured).toBe(true);
  });

  it("trims trailing slashes from URLs", () => {
    const config = getConfig({ ...FULL_ENV, NEXT_PUBLIC_APP_URL: "https://spacecoord.example/" });
    expect(config.appUrl).toBe("https://spacecoord.example");
    expect(config.supabaseUrl).toBe("https://example.supabase.co");
  });

  it("produces a client-safe summary without credential values", () => {
    const summary = publicConfigSummary(getConfig({ ...FULL_ENV, SPACECOORD_MODE: "mock" }));
    expect(summary).toMatchObject({
      mode: "mock",
      isMock: true,
      banner: MOCK_MODE_BANNER,
      fireworksModel: "auto",
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain(FULL_ENV.SUPABASE_SERVICE_ROLE_KEY);
    expect(serialized).not.toContain(FULL_ENV.FIREWORKS_API_KEY);
    expect(serialized).not.toContain(FULL_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    expect(Object.keys(summary).sort()).toEqual([
      "appUrl",
      "banner",
      "fireworksModel",
      "isMock",
      "missingForLive",
      "mode",
    ]);
  });
});