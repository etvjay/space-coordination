import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getConfig } from "../lib/config";
import { closePgDbPools } from "../lib/db/client";
import { getStore } from "../lib/store";
import { liveStore } from "../lib/store/live-store";
import { StoreError } from "../lib/store/types";

const ENV_KEYS = [
  "SPACECOORD_MODE",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "FIREWORKS_API_KEY",
  "FIREWORKS_API_KEY",
  "DATABASE_URL",
] as const;

const LIVE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://project-ref.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-placeholder",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-placeholder",
  FIREWORKS_API_KEY: "fireworks-placeholder",
  // Port 1 on loopback refuses connections immediately: present but unreachable.
  DATABASE_URL: "postgres://spacecoord:placeholder@127.0.0.1:1/spacecoord?connect_timeout=1",
};

const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) saved[key] = value;
    delete process.env[key];
  }
});

afterEach(async () => {
  await closePgDbPools();
  for (const key of ENV_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    delete saved[key];
  }
});

describe("mock vs live store selection (honesty rule)", () => {
  it("stays fully in mock mode when DATABASE_URL is absent", async () => {
    expect(getConfig().isMock).toBe(true);
    const store = getStore();
    expect(store.kind).toBe("mock");
    expect(await store.getGoal("99999999-9999-4999-8999-999999999999")).toBeNull();
  });

  it("fails closed with 503 BACKEND_UNAVAILABLE when DATABASE_URL is present but unreachable", async () => {
    Object.assign(process.env, LIVE_ENV);
    const config = getConfig();
    expect(config.isMock).toBe(false);
    expect(config.mode).toBe("live");
    expect(config.liveBackendReady).toBe(true);

    const store = getStore();
    expect(store.kind).toBe("live");
    await expect(store.getGoal("99999999-9999-4999-8999-999999999999")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof StoreError &&
        error.code === "BACKEND_UNAVAILABLE" &&
        error.httpStatus === 503,
    );
  });

  it("refuses to serve live store calls when DATABASE_URL is missing", async () => {
    await expect(liveStore.getGoal("99999999-9999-4999-8999-999999999999")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof StoreError &&
        error.code === "BACKEND_NOT_CONFIGURED" &&
        error.httpStatus === 503,
    );
  });
});
