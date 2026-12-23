import { assertSettings } from "./lib/settings";

// Production entry point: check the settings, then start the built server.
try {
  assertSettings();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Settings check failed");
  process.exit(1);
}
const entry = new URL("../dist/server/entry.mjs", import.meta.url).href;
await import(entry);
