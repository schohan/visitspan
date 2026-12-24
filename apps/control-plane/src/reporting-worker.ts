import { setTimeout as delay } from "node:timers/promises";
import { closeMongo, getMongoDb } from "./lib/db-config";
import { whatsappConfig } from "./lib/features/reporting-assistant/whatsapp-config";
import { safeErrorMessage } from "./lib/errors";
import { keepLogs, logError } from "./lib/log";
import { heartbeat } from "./lib/modules/health/heartbeat";
import { assertSettings, settings } from "./lib/settings";
import { workWhatsApp } from "./lib/features/reporting-assistant/whatsapp";

assertSettings();
keepLogs("reporting");
const config = whatsappConfig();
if (!config) throw new Error("WhatsApp reporting configuration is incomplete.");
const db = await getMongoDb();
const beat = heartbeat(db, "reporting");
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { stopping = true; });
}
try {
  do {
    try {
      if (!settings.reportingWorkerOnce) await beat();
      if (!await workWhatsApp(db, config) && !settings.reportingWorkerOnce) await delay(1000);
    } catch (error) {
      logError({ msg: "WhatsApp reporting worker could not process its queue", error: safeErrorMessage(error) });
      if (settings.reportingWorkerOnce) process.exitCode = 1;
      else await delay(5000);
    }
  } while (!stopping && !settings.reportingWorkerOnce);
} finally {
  await closeMongo();
}
