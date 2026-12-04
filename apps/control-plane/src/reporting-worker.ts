import { setTimeout as delay } from "node:timers/promises";
import { closeMongo, getMongoDb } from "./lib/db-config";
import { whatsappConfig } from "./lib/features/reporting-assistant/whatsapp-config";
import { workWhatsApp } from "./lib/features/reporting-assistant/whatsapp";

const config = whatsappConfig();
if (!config) throw new Error("WhatsApp reporting configuration is incomplete.");
const db = await getMongoDb();
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { stopping = true; });
}
try {
  do {
    try {
      if (!await workWhatsApp(db, config) && process.env.REPORTING_WORKER_ONCE !== "1") await delay(1000);
    } catch {
      console.error("WhatsApp reporting worker could not process its queue.");
      if (process.env.REPORTING_WORKER_ONCE === "1") process.exitCode = 1;
      else await delay(5000);
    }
  } while (!stopping && process.env.REPORTING_WORKER_ONCE !== "1");
} finally {
  await closeMongo();
}
