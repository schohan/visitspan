import { closeMongo, getMongoDb } from "../lib/db-config";
import { runBoot } from "../lib/boot";
import { assertSettings } from "../lib/settings";

// The release step: migrations, roles and the first administrator.
assertSettings();
const db = await getMongoDb();
await runBoot(db);
await closeMongo();
