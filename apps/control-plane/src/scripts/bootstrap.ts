import { closeMongo, getMongoDb } from "../lib/db-config";
import { runBoot } from "../lib/boot";
import { assertSettings, settings } from "../lib/settings";

// The release step on a server: migrations, roles and the first administrator.
// `visitspan deploy` runs it after a backup. For a developer's own database, see db.ts.
assertSettings();
console.log(`Environment ${settings.environment}, database ${settings.mongoDb}`);
const db = await getMongoDb();
await runBoot(db, (line) => console.log(line));
await closeMongo();
