import "./load-env";
import type { Db } from "mongodb";
import { MongoClient } from "mongodb";

let client: MongoClient | null = null;
let database: Db | null = null;

export function setMongoDb(db: Db | null): void {
  database = db;
}

export async function getMongoDb(): Promise<Db> {
  if (database) return database;
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is required");
  if (!client) {
    const maxPoolSize = Number(process.env.MONGODB_POOL_SIZE ?? 10);
    const next = new MongoClient(uri, {
      maxPoolSize: Number.isFinite(maxPoolSize) ? maxPoolSize : 10,
      retryWrites: true,
    });
    try {
      await next.connect();
    } catch (error) {
      await next.close().catch(() => undefined);
      throw error;
    }
    client = next;
  }
  database = client.db(process.env.MONGODB_DB ?? "visitspan");
  return database;
}

export async function closeMongo(): Promise<void> {
  await client?.close();
  client = null;
  database = null;
}
