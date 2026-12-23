import { assertSettings } from "./lib/settings";

// Production entry point: check the settings, then start the built server.
try {
  assertSettings();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Settings check failed");
  process.exit(1);
}
process.env.ASTRO_NODE_AUTOSTART = "disabled";
const entry = new URL("../dist/server/entry.mjs", import.meta.url).href;
const { startServer } = await import(entry);
const { server } = startServer();
// Node ends a request after five minutes by default, which cuts off large uploads.
server.server.requestTimeout = 2 * 60 * 60 * 1000;
