import type { Db } from "mongodb";
import { safeErrorMessage } from "@/lib/errors";
import { isDuplicateKey } from "@/lib/features/video-processing/collections";
import { MIGRATIONS, type Migration } from "./migrations";

type Applied = { id: string; appliedAt: Date; ms?: number };
type Lock = { _id: "migrations"; owner: string; expiresAt: Date };

const LOCK_MS = 60_000;
const WAIT_MS = 120_000;

const applied = (db: Db) => db.collection<Applied>("schemaMigrations");
const locks = (db: Db) => db.collection<Lock>("migrationLock");

/** Runs every migration this database has not had, in order. Stops at the first that fails. Returns the ids it ran. */
export async function runMigrations(
  db: Db,
  { report = () => {}, migrations = MIGRATIONS, waitMs = WAIT_MS }: { report?: (line: string) => void; migrations?: readonly Migration[]; waitMs?: number } = {},
): Promise<string[]> {
  if ((await pending(db, migrations)).length === 0) return [];
  return withLock(db, waitMs, report, async () => {
    const ran: string[] = [];
    // Read again: another process may have run them while this one waited.
    for (const { id, run } of await pending(db, migrations)) {
      const started = Date.now();
      try {
        await run(db);
      } catch (error) {
        throw new Error(`Migration ${id} failed: ${safeErrorMessage(error)}`, { cause: error });
      }
      const ms = Date.now() - started;
      await applied(db).insertOne({ id, appliedAt: new Date(), ms });
      report(`${id} (${ms} ms)`);
      ran.push(id);
    }
    return ran;
  });
}

export async function isMigrated(db: Db): Promise<boolean> {
  return (await pending(db, MIGRATIONS)).length === 0;
}

/** Every migration this version knows, and any a newer version ran that this one does not know. */
export async function migrationStatus(db: Db): Promise<{ known: { id: string; appliedAt: Date | null }[]; newer: string[] }> {
  const rows = await applied(db).find().sort({ id: 1 }).toArray();
  return {
    known: MIGRATIONS.map(({ id }) => ({ id, appliedAt: rows.find((row) => row.id === id)?.appliedAt ?? null })),
    newer: rows.map((row) => row.id).filter((id) => !MIGRATIONS.some((item) => item.id === id)),
  };
}

async function pending(db: Db, migrations: readonly Migration[]): Promise<Migration[]> {
  const done = new Set(await applied(db).distinct("id"));
  return migrations.filter(({ id }) => !done.has(id));
}

/** One process migrates at a time. A lock whose process died is free again after a minute. */
async function withLock<T>(db: Db, waitMs: number, report: (line: string) => void, run: () => Promise<T>): Promise<T> {
  const owner = crypto.randomUUID();
  const deadline = Date.now() + waitMs;
  let told = false;
  while (!(await takeLock(db, owner))) {
    if (Date.now() >= deadline) throw new Error("Another process is still running migrations. Try again when it has finished.");
    if (!told) report("Waiting for another process to finish its migrations");
    told = true;
    await new Promise((resolve) => setTimeout(resolve, Math.min(500, waitMs)));
  }
  // A long migration keeps its lock.
  const renew = setInterval(() => {
    locks(db).updateOne({ _id: "migrations", owner }, { $set: { expiresAt: new Date(Date.now() + LOCK_MS) } }).catch(() => undefined);
  }, LOCK_MS / 3);
  try {
    return await run();
  } finally {
    clearInterval(renew);
    await locks(db).deleteOne({ _id: "migrations", owner });
  }
}

async function takeLock(db: Db, owner: string): Promise<boolean> {
  const now = Date.now();
  try {
    await locks(db).updateOne(
      { _id: "migrations", expiresAt: { $lte: new Date(now) } },
      { $set: { owner, expiresAt: new Date(now + LOCK_MS) } },
      { upsert: true },
    );
    return true;
  } catch (error) {
    // Someone holds it, so the upsert tried to add a second lock.
    if (isDuplicateKey(error)) return false;
    throw error;
  }
}
