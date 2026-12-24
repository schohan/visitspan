import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient } from "mongodb";
import { afterAll, beforeAll } from "vitest";
import { resetAuth } from "@/lib/auth";
import { resetBoot, runBoot } from "@/lib/boot";
import { getMongoDb, setMongoDb } from "@/lib/db-config";
import { mongoVersion } from "./mongodb";

let server: MongoMemoryServer | undefined;
let client: MongoClient | undefined;
let uri = "";

export function testMongoUri(): string {
  return uri;
}

beforeAll(async () => {
  process.env.VISITSPAN_EMAIL_ENABLED = "false";
  // A developer's own mail server, read from .env.
  process.env.VISITSPAN_EMAIL_API_URL = "";
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
  process.env.BETTER_AUTH_URL = "http://localhost:4321";
  process.env.BOOTSTRAP_ADMIN_EMAIL = "admin@visitspan.test";
  process.env.BOOTSTRAP_ADMIN_PASSWORD = "super-secret-password";
  process.env.RATE_LIMIT_PER_WINDOW = "60";
  process.env.RATE_LIMIT_WINDOW_MS = "60000";
  process.env.NODE_ENV = "test";
  process.env.VISITSPAN_ENV = "development";
  process.env.CAMERA_TEST_ALLOW_PRIVATE = "true";
  server = await MongoMemoryServer.create({
    binary: { version: mongoVersion },
  });
  uri = server.getUri();
  client = new MongoClient(uri);
  await client.connect();
  setMongoDb(client.db("visitspan"));
  resetAuth();
  resetBoot();
  await runBoot(await getMongoDb());
});

afterAll(async () => {
  resetAuth();
  await client?.close();
  await server?.stop();
});
