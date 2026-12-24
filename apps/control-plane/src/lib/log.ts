import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveLocalPath } from "@/lib/load-env";
import { settings } from "@/lib/settings";

/** Each service keeps its own files, about 100 MB in all. The worker does the same in logs.py. */
export const LOG_SERVICES = ["web", "worker", "reporting"] as const;
export type LogService = (typeof LOG_SERVICES)[number];
export const LOG_FILES = 5;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_TEXT = 4000;

/** Added to every line written while a request is handled. `accountId` is the sign-in account, for pages that do not look up the person. */
export type LogContext = { requestId: string; organizationId?: string; userId?: string; accountId?: string };
const request = new AsyncLocalStorage<LogContext>();

export const withLogContext = <T>(context: LogContext, run: () => T): T => request.run(context, run);
/** For work a request starts but does not own, such as a timer. */
export const outsideRequest = <T>(run: () => T): T => request.exit(run);
export const logContext = (): LogContext | undefined => request.getStore();
export function tagLog(fields: Partial<LogContext>): void {
  const context = request.getStore();
  if (context) Object.assign(context, fields);
}

export function logInfo(fields: Record<string, unknown>): void {
  const line = format("info", fields);
  console.log(line);
  keep(line);
}

export function logError(fields: Record<string, unknown>): void {
  const line = format("error", fields);
  console.error(line);
  keep(line);
}

function format(level: string, fields: Record<string, unknown>): string {
  const line = { level, time: new Date().toISOString(), ...request.getStore(), ...fields };
  return JSON.stringify(line, (key, value: unknown) =>
    SECRET_NAME.test(key) ? "[removed]" : typeof value === "string" ? withoutSecrets(value) : value);
}

// The same rules as logs.py. Change them together.
const SECRET_NAME = /password|secret|token|authorization|cookie|credential|api_?key/i;
const SECRETS: [RegExp, string][] = [
  // Any full address: camera streams and database addresses hold passwords, and invitation links are keys.
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[address removed]"],
  [/\bBearer\s+\S+/gi, "Bearer [removed]"],
  [/\bvs_[\w-]{20,}/g, "[removed]"],
  [/\b(\w*(?:password|secret|token|api_?key|signature))(["']?\s*[=:]\s*)[^\s&,;]+/gi, "$1$2[removed]"],
];

export function withoutSecrets(text: string): string {
  const clean = SECRETS.reduce((left, [pattern, instead]) => left.replace(pattern, instead), text);
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT)}…` : clean;
}

export function logPath(service: LogService, index = 0): string {
  return join(resolveLocalPath(settings.logDir), `${service}.log${index ? `.${index}` : ""}`);
}

let service: LogService | null = null;
let failing = false;

/** Also keep this process's lines in files, for the Logs page. One process per service, because it renames them. */
export function keepLogs(name: LogService | null): void {
  service = name;
}

function keep(line: string): void {
  if (!service) return;
  try {
    appendLog(service, `${line}\n`);
    failing = false;
  } catch (error) {
    // Said once. A full disk must not stop the app.
    if (!failing) console.error(JSON.stringify({ level: "error", time: new Date().toISOString(), msg: "log file not written", error: error instanceof Error ? error.message : "" }));
    failing = true;
  }
}

export function appendLog(name: LogService, text: string, maxBytes = MAX_BYTES): void {
  const path = logPath(name);
  const size = statSync(path, { throwIfNoEntry: false })?.size;
  if (size === undefined) mkdirSync(dirname(path), { recursive: true });
  else if (size > 0 && size + Buffer.byteLength(text) > maxBytes) {
    // The oldest is overwritten.
    for (let index = LOG_FILES - 1; index > 0; index -= 1) {
      if (existsSync(logPath(name, index - 1))) renameSync(logPath(name, index - 1), logPath(name, index));
    }
  }
  appendFileSync(path, text, { mode: 0o640 });
}
