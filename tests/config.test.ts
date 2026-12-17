import { describe, expect, it } from "vitest";
import {
  LIVE_MODE_PENDING_BANNER,
  MOCK_MODE_BANNER,
  getConfig,
  publicConfigSummary,
} from "../lib/config";

const FULL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co/",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-placeholder-not-a-secret",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-placeholder-not-a-secret",
  FIREWORKS_API_KEY: "fireworks-placeholder-not-a-secret",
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
    // The Supabase-backed store is not wired in this scaffold, so the honest banner stays.
    expect(config.liveBackendReady).toBe(false);
    expect(config.banner).toBe(LIVE_MODE_PENDING_BANNER);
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