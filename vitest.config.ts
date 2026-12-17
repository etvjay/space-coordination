import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // scripts/smoke-live.ts is deliberately excluded: it is the only path that may
    // make a real Fireworks call, and it is never imported by the test suite.
    exclude: ["node_modules/**", "scripts/**"],
  },
});
