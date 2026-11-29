import { closeMongo, getMongoDb } from "../lib/db-config";
import { runBoot } from "../lib/boot";

const db = await getMongoDb();
await runBoot(db);
await closeMongo();
