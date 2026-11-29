import { closeMongo, getMongoDb } from "./lib/db-config";
import { detectorFromEnv } from "./lib/features/video-processing/detection/env";
import { runVideoWorker } from "./lib/features/video-processing/run";
import { runIdle } from "./lib/worker/idle";

const db = await getMongoDb();
await runIdle(db);
await runVideoWorker(db, detectorFromEnv());
await closeMongo();
