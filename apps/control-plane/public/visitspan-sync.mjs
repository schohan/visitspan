// Run with Node.js 22+ on the recorder's export computer.
import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [, , endpoint, directory, option] = process.argv;
const token = process.env.VISITSPAN_TOKEN;
if (!endpoint || !directory || !token) {
  console.error("Set VISITSPAN_TOKEN and run node visitspan-sync.mjs URL FOLDER [--once]");
  process.exit(1);
}
const url = new URL(endpoint);
if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
  throw new Error("Use HTTPS for Visitspan");
}
const folder = resolve(directory);
const hash = value => createHash("sha256").update(value).digest("hex");
const stateDir = join(homedir(), ".visitspan");
await mkdir(stateDir, { recursive: true, mode: 0o700 });
const state = join(stateDir, hash(token + folder) + ".json");
let sent = {};
try {
  sent = JSON.parse(await readFile(state, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

async function send(method, body, headers) {
  const response = await fetch(url, {
    method, body, redirect: "error", signal: AbortSignal.timeout(180000),
    headers: { ...headers, authorization: "Bearer " + token }
  });
  if ([401, 403].includes(response.status)) {
    console.error("Connection denied. Check the token and owner access.");
    process.exit(1);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error("HTTP " + response.status), { status: response.status });
  }
  const result = await response.json();
  if (!(method === "PUT" ? result.accepted : result.ok)) throw new Error("Unexpected response");
}

async function scan() {
  const files = new Map();
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith(".") || !/\.(mp4|mov)$/i.test(entry.name)) continue;
    const path = join(folder, entry.name);
    const info = await stat(path);
    const key = hash(entry.name);
    const version = [info.size, info.mtimeMs, info.ctimeMs].join("-");
    files.set(key, { path, name: entry.name, version, info });
  }
  return files;
}

async function report(pending, failed, folderError = false) {
  await send("POST", JSON.stringify({ pending, failed, folderError }), { "content-type": "application/json" });
}

const rejected = new Map();
let previous = new Map();
let delay = 15000;
do {
  try {
    let files;
    try {
      files = await scan();
    } catch (error) {
      await report(0, 0, true);
      throw error;
    }
    const queue = [...files].filter(([key, file]) => sent[key] !== file.version);
    const eligible = queue.filter(([key, file]) => rejected.get(key) !== file.version);
    let pending = eligible.length;
    let failed = queue.length - pending;
    let transient = false;
    let processed = 0;
    if (!previous.size || !pending) await report(pending, failed);
    for (const [key, file] of eligible) {
      if (previous.get(key)?.version !== file.version) continue;
      try {
        if (!file.info.size || file.info.size > 64 * 1024 * 1024) throw Object.assign(new Error("Export a nonempty clip up to 64 MiB"), { status: 413 });
        const blob = await openAsBlob(file.path);
        await send("PUT", blob, {
          "x-file-name": encodeURIComponent(file.name),
          "x-file-modified": file.info.mtime.toISOString()
        });
        const next = { ...sent, [key]: file.version };
        await writeFile(state + ".tmp", JSON.stringify(next), { mode: 0o600 });
        await rename(state + ".tmp", state);
        sent = next;
        console.log("Delivered", file.name);
      } catch (error) {
        if (error.status === 429 || error.status >= 500) throw error;
        if ([400, 413, 422].includes(error.status)) rejected.set(key, file.version);
        else transient = true;
        failed++;
        console.error(file.name, error.message);
      }
      pending--;
      if (++processed % 10 === 0 && pending) await report(pending, failed);
    }
    if (eligible.length && previous.size) await report(pending, failed);
    if (option === "--once" && previous.size + files.size === 0) break;
    if (option === "--once" && previous.size) {
      process.exitCode = failed || pending ? 1 : 0;
      break;
    }
    previous = files;
    delay = transient ? Math.min(delay * 2, 120000) : 15000;
  } catch (error) {
    console.error(error.message);
    if (option === "--once") process.exit(1);
    delay = Math.min(delay * 2, 120000);
  }
  await sleep(delay);
} while (true);
