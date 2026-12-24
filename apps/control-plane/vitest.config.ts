import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = fileURLToPath(new URL("./src", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": src,
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Each file starts its own MongoDB in setup.ts, so files can run side by side.
    maxWorkers: 4,
    hookTimeout: 120000,
    testTimeout: 30000,
    globalSetup: ["./src/test/mongodb.ts"],
    setupFiles: ["./src/test/setup.ts"],
  },
});
