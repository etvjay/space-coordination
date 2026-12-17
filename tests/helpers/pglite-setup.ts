/**
 * Setup file for the vitest "pglite" project.
 *
 * Boots the shared PGlite instance (Postgres WASM + migration 001) BEFORE any test or hook
 * runs. On this shared, frequently CPU-starved host a cold WASM boot can take minutes; doing
 * it inside beforeEach blows hook timeouts and leaves the worker silent long enough for
 * vitest's fixed 60s birpc "onTaskUpdate" window to expire. Setup files have no timeout, and
 * no task updates are in flight while this module runs, so the boot is safe here. The
 * instance is cached on globalThis (see tests/helpers/pglite.ts); every later
 * createPgliteHarness() call only truncates, which is fast.
 */

import { createPgliteHarness } from "./pglite";

const harness = await createPgliteHarness();
await harness.close();
