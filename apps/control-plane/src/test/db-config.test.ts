import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeMongo, getMongoDb, setMongoDb } from "@/lib/db-config";
import { testMongoUri } from "./setup";

describe("closing the database", () => {
  let shared: Awaited<ReturnType<typeof getMongoDb>>;

  beforeEach(async () => {
    shared = await getMongoDb();
    vi.stubEnv("MONGODB_URI", testMongoUri());
    vi.stubEnv("MONGODB_DB", "close-test");
    setMongoDb(null);
  });

  afterEach(async () => {
    await closeMongo();
    setMongoDb(shared);
    vi.unstubAllEnvs();
  });

  // The sign-in library creates its indexes in the background, and the release step closes straight after.
  it("lets work that nobody waited for finish first", async () => {
    const db = await getMongoDb();
    const started = Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
      db.collection(`background${index}`).createIndex({ email: 1 }, { name: "email", unique: true })));
    await closeMongo();
    expect((await started).map((result) => result.status)).toEqual(Array(8).fill("fulfilled"));
  });

  it("does not wait forever", async () => {
    const db = await getMongoDb();
    await db.collection("slow").insertOne({});
    const slow = db.collection("slow").findOne({ $where: "sleep(3000) || true" });
    const outcome = Promise.allSettled([slow]);
    const before = Date.now();
    await closeMongo(200);
    expect(Date.now() - before).toBeLessThan(2000);
    expect((await outcome)[0].status).toBe("rejected");
  });
});
