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
    fileParallelism: false,
    maxWorkers: 1,
    hookTimeout: 120000,
    testTimeout: 30000,
    setupFiles: ["./src/test/setup.ts"],
  },
});
