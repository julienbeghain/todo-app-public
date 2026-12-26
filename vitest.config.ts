import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    server: { deps: { inline: ["convex-test"] } },
    include: ["tests/**/*.test.ts"],
    // The owner's id the Convex functions check callers against, as a deployment's environment sets it.
    env: { OWNER_ID: "test-owner" },
  },
});
