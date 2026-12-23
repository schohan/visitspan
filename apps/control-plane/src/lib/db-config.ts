import type { Db } from "mongodb";
import { MongoClient } from "mongodb";
import { settings } from "@/lib/settings";

let client: MongoClient | null = null;
let database: Db | null = null;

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

export async function closeMongo(): Promise<void> {
  await client?.close();
  client = null;
  database = null;
}
