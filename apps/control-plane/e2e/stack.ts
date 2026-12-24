import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoMemoryServer } from "mongodb-memory-server";
import { admin } from "./admin";

// The built app, the real worker and a throwaway database, for the browser tests.
// Nothing here reads the developer's .env or database. Only the person detector
// is replaced, in worker.py.
const root = join(import.meta.dirname, "../../..");
const executionPlane = join(root, "apps/execution-plane");
const venvPython = join(executionPlane, ".venv/bin/python");
const files = await mkdtemp(join(tmpdir(), "visitspan-browser-"));
const mongo = await MongoMemoryServer.create({ binary: { version: "7.0.21" } });

const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: "production",
  VISITSPAN_ENV: "development",
  HOST: "localhost",
  PORT: "4329",
  MONGODB_URI: mongo.getUri(),
  MONGODB_DB: "visitspan-test",
  BETTER_AUTH_URL: "http://localhost:4329",
  // The journeys share one administrator and work faster than a person.
  RATE_LIMIT_PER_WINDOW: "600",
  BETTER_AUTH_SECRET: "browser-test-secret-browser-test-secret",
  PROCESSING_SERVICE_TOKEN: "browser-test-token-browser-test-token",
  CAMERA_CREDENTIAL_KEY: "0".repeat(64),
  BOOTSTRAP_ADMIN_EMAIL: admin.email,
  BOOTSTRAP_ADMIN_PASSWORD: admin.password,
  VISITSPAN_EMAIL_ENABLED: "false",
  VIDEO_STORAGE_DIR: join(files, "storage"),
  VIDEO_ARTIFACT_DIR: join(files, "artifacts"),
  LOG_DIR: join(files, "logs"),
};

const children: ChildProcess[] = [];
let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  await mongo.stop();
  await rm(files, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGTERM", () => void stop(0));
process.on("SIGINT", () => void stop(0));

function start(command: string, args: string[], extra: NodeJS.ProcessEnv = {}): ChildProcess {
  const child = spawn(command, args, { cwd: join(root, "apps/control-plane"), env: { ...env, ...extra }, stdio: "inherit" });
  children.push(child);
  return child;
}

// The release step first, then the app and worker, as a deploy does.
const migrated = await new Promise<number | null>((resolve) =>
  start(process.execPath, ["--import", "tsx", "src/scripts/bootstrap.ts"]).on("exit", resolve));
if (migrated !== 0) await stop(1);

const python = existsSync(venvPython) ? venvPython : "python3";
for (const child of [
  start(process.execPath, ["--import", "tsx", "src/server.ts"]),
  start(python, [join(import.meta.dirname, "worker.py")], { WORKER_ONCE: "0" }),
]) child.on("exit", () => void stop(1));
