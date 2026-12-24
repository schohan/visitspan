import type { Db } from "mongodb";

/** When a worker last looked for work, so the health page can tell an idle worker from a stopped one. heartbeat.py writes the same for the video worker. */
export type WorkerName = "worker" | "reporting";
type Heartbeat = { _id: WorkerName; seenAt: Date };

const EVERY_MS = 30_000;
/** Several missed beats, so a slow moment is not a stopped worker. */
export const SILENT_MS = 120_000;

const heartbeats = (db: Db) => db.collection<Heartbeat>("workerHeartbeats");

export async function lastSeen(db: Db, name: WorkerName): Promise<Date | null> {
  return (await heartbeats(db).findOne({ _id: name }))?.seenAt ?? null;
}

/** Call as often as you like. It writes twice a minute. */
export function heartbeat(db: Db, name: WorkerName): (now?: Date) => Promise<void> {
  let last = 0;
  return async (now = new Date()) => {
    if (now.getTime() - last < EVERY_MS) return;
    await heartbeats(db).updateOne({ _id: name }, { $set: { seenAt: now } }, { upsert: true });
    last = now.getTime();
  };
}
