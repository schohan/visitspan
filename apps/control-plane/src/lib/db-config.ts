import { setTimeout as delay } from "node:timers/promises";
import type { Db } from "mongodb";
import { MongoClient } from "mongodb";
import { settings } from "@/lib/settings";

let client: MongoClient | null = null;
let database: Db | null = null;
/** Operations that hold a connection, or are waiting for one. */
let running = 0;

export function setMongoDb(db: Db | null): void {
  database = db;
}

export async function getMongoDb(): Promise<Db> {
  if (database) return database;
  const uri = settings.mongoUri;
  if (!uri) throw new Error("MONGODB_URI is required");
  if (!client) {
    const next = new MongoClient(uri, {
      maxPoolSize: settings.mongoPoolSize,
      retryWrites: true,
    });
    running = 0;
    next.on("connectionCheckOutStarted", () => { running += 1; });
    next.on("connectionCheckOutFailed", () => { running -= 1; });
    next.on("connectionCheckedIn", () => { running -= 1; });
    try {
      await next.connect();
    } catch (error) {
      await next.close().catch(() => undefined);
      throw error;
    }
    client = next;
  }
  database = client.db(settings.mongoDb);
  return database;
}

/**
 * Lets running operations finish, then closes. The sign-in library creates its indexes in the
 * background, and closing at once would log them as failed. After `limitMs` it closes anyway.
 */
export async function closeMongo(limitMs = 10_000): Promise<void> {
  if (client) {
    const deadline = Date.now() + limitMs;
    // Quiet twice in a row, because an operation takes a moment to ask for its connection.
    for (let quiet = 0; quiet < 2 && Date.now() < deadline;) {
      await delay(20);
      quiet = running > 0 ? 0 : quiet + 1;
    }
    await client.close();
  }
  client = null;
  database = null;
}
