import { getConfig } from "../config";
import { liveStore } from "./live-store";
import { mockStore } from "./mock-store";
import type { SpaceCoordStore } from "./types";

/**
 * Returns the store for the current environment. Decided per call from env so tests can
 * flip configuration without re-importing modules.
 */
export function getStore(): SpaceCoordStore {
  return getConfig().isMock ? mockStore : liveStore;
}

export { resetMockStore } from "./mock-store";
export * from "./types";
