import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { getMongoDb } from "@/lib/db-config";
import { isMigrated, migrationStatus, runMigrations } from "@/lib/db/migrate";
import { MIGRATIONS } from "@/lib/db/migrations";
import { localDatabaseProblem } from "@/lib/settings";

/** An empty database on the test server. */
async function emptyDb(): Promise<Db> {
  return (await getMongoDb() as Db & { client: { db(name: string): Db } }).client.db(`m${crypto.randomUUID().slice(0, 8)}`);
}

async function indexes(db: Db): Promise<string[]> {
  const names = (await db.listCollections().toArray()).map((item) => item.name).filter((name) => name !== "schemaMigrations" && name !== "migrationLock");
  const rows = await Promise.all(names.map(async (name) => (await db.collection(name).indexes()).map((index) => `${name} ${JSON.stringify(index)}`)));
  return rows.flat().sort();
}

const ids = MIGRATIONS.map((item) => item.id);

describe("migrations", () => {
  it("are numbered in order, one file each", () => {
    const files = readdirSync(new URL("../lib/db/migrations", import.meta.url)).filter((name) => name !== "index.ts").sort();
    expect(files).toEqual(ids.map((id) => `${id}.ts`));
    expect(ids.map((id) => Number(id.slice(0, 4)))).toEqual(ids.map((_, index) => index + 1));
  });

  it("set up a new database, and do nothing the second time", async () => {
    const db = await emptyDb();
    const lines: string[] = [];
    expect(await isMigrated(db)).toBe(false);
    expect(await runMigrations(db, { report: (line) => lines.push(line) })).toEqual(ids);
    expect(lines).toHaveLength(ids.length);
    expect(await isMigrated(db)).toBe(true);
    expect(await runMigrations(db)).toEqual([]);
  });

  it("bring an older database to the same place as a new one, and can each run twice", async () => {
    const fresh = await emptyDb();
    const older = await emptyDb();
    await runMigrations(fresh);
    await runMigrations(older, { migrations: MIGRATIONS.slice(0, 7) });
    expect((await migrationStatus(older)).known.filter((item) => !item.appliedAt).map((item) => item.id)).toEqual(ids.slice(7));
    expect(await runMigrations(older)).toEqual(ids.slice(7));
    expect(await indexes(older)).toEqual(await indexes(fresh));
    for (const { run } of MIGRATIONS) await run(older);
    expect(await indexes(older)).toEqual(await indexes(fresh));
  });

  it("run once when two processes start together", async () => {
    const db = await emptyDb();
    let runs = 0;
    const migrations = [{ id: "0001-slow", run: async () => { runs += 1; await new Promise((resolve) => setTimeout(resolve, 200)); } }];
    const results = await Promise.all([runMigrations(db, { migrations }), runMigrations(db, { migrations })]);
    expect(runs).toBe(1);
    expect(results.flat()).toEqual(["0001-slow"]);
    expect(await db.collection("migrationLock").countDocuments()).toBe(0);
  });

  it("wait for a lock that is held, and take one whose process died", async () => {
    const db = await emptyDb();
    const migrations = [{ id: "0001-any", run: async () => undefined }];
    const locks = db.collection<{ _id: string; owner: string; expiresAt: Date }>("migrationLock");
    await locks.insertOne({ _id: "migrations", owner: "someone", expiresAt: new Date(Date.now() + 60_000) });
    await expect(runMigrations(db, { migrations, waitMs: 50 })).rejects.toThrow("Another process");
    await locks.updateOne({ _id: "migrations" }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    expect(await runMigrations(db, { migrations })).toEqual(["0001-any"]);
  });

  it("stop at the first failure, name it, and carry on from there next time", async () => {
    const db = await emptyDb();
    let broken = true;
    const ran: string[] = [];
    const step = (id: string) => ({ id, run: async () => { if (id === "0002-b" && broken) throw new Error("no room"); ran.push(id); } });
    const migrations = ["0001-a", "0002-b", "0003-c"].map(step);
    await expect(runMigrations(db, { migrations })).rejects.toThrow("Migration 0002-b failed: no room");
    broken = false;
    expect(await runMigrations(db, { migrations })).toEqual(["0002-b", "0003-c"]);
    expect(ran).toEqual(["0001-a", "0002-b", "0003-c"]);
  });

  it("report ones from a newer version", async () => {
    const db = await emptyDb();
    await db.collection("schemaMigrations").insertOne({ id: "9999-future", appliedAt: new Date() });
    expect((await migrationStatus(db)).newer).toEqual(["9999-future"]);
  });
});

describe("local database commands", () => {
  const problem = (source: Record<string, string | undefined>) => localDatabaseProblem({ MONGODB_URI: "mongodb://localhost:27017", ...source });
  const remote = "mongodb+srv://user:secret@cluster.example.net/";

  it("run on a developer's own database", () => {
    expect(problem({})).toBeNull();
    expect(problem({ MONGODB_URI: "mongodb://user:secret@127.0.0.1:27017/?a=b", MONGODB_DB: "visitspan-dev" })).toBeNull();
    expect(problem({ MONGODB_URI: remote, MONGODB_DB: "visitspan-dev" })).toBeNull();
  });

  it("refuse staging, production, and a shared server that could be either", () => {
    for (const source of [
      { VISITSPAN_ENV: "production" }, { VISITSPAN_ENV: "staging", MONGODB_DB: "visitspan-staging" }, { NODE_ENV: "production" },
      { MONGODB_DB: "visitspan-staging" }, { MONGODB_URI: remote }, { MONGODB_URI: "mongodb://localhost:27017,db.example.net:27017" }, { MONGODB_URI: "" },
    ]) {
      expect(problem(source), JSON.stringify(source)).toContain("visitspan deploy");
      expect(problem(source)).not.toContain("secret");
    }
  });
});
