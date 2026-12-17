import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // scripts/smoke-live.ts is deliberately excluded: it is the only path that may
    // make a real Fireworks call, and it is never imported by the test suite.
    //
    // Projects (Vitest 3 replacement for poolMatchGlobs): WASM-backed PGlite test
    // files get their own SERIAL pool — one fork process, one file at a time, one
    // booted PGlite instance (tests/helpers/pglite.ts reuses the booted instance
    // and truncates between harnesses). This host is CPU-starved while several
    // agents share it; concurrent PGlite boots take 40-100s each there and blew
    // the default 10s hook timeout, so the pglite project also raises test/hook
    // timeouts generously. Fast unit tests keep the default parallel pool.
    projects: [
      {
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/**/*.test.ts"],
          exclude: [
            "node_modules/**",
            "scripts/**",
            "tests/**/*.pglite.test.ts",
            "tests/ingest.pipeline.test.ts",
          ],
        },
      },
      {
        test: {
          name: "pglite",
          environment: "node",
          include: ["tests/**/*.pglite.test.ts", "tests/ingest.pipeline.test.ts"],
          // One PGlite WASM instance at a time: single fork, sequential files,
          // module registry shared across files so the instance boots once per run.
          pool: "forks",
          poolOptions: { forks: { singleFork: true } },
          isolate: false,
          // Boot the shared instance before any test/hook runs (see the file header):
          // a cold WASM boot inside a hook exceeds even generous timeouts when the
          // shared host is saturated.
          setupFiles: ["tests/helpers/pglite-setup.ts"],
          // Generous timeouts: even with the boot pre-paid, a saturated host can
          // stretch ordinary queries and hooks far past the 5s/10s defaults.
          testTimeout: 120_000,
          hookTimeout: 240_000,
        },
      },
    ],
  },
});
