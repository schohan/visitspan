import type { Db } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { LOG_SERVICES, type LogService } from "@/lib/log";
import { requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { dateArg, findPeople, findTenants } from "@/lib/modules/admin/find";
import { newestLines } from "@/lib/modules/admin/log-files";
import type { OrganizationDoc, UserDoc } from "@/lib/types";
import { isRecord, pageArgs, parseObjectId } from "@/lib/validate";

/** One search reads this much, then offers to go on. A rare match could otherwise mean reading every file. */
const MAX_READ = 32 * 1024 * 1024;
const LEVELS: Record<string, readonly string[]> = { error: ["error", "critical"], warning: ["warning", "error", "critical"] };

type Line = Record<string, unknown>;
type Found = { service: LogService; time: number; line: Line };

/** What the web app and the workers logged, newest first. */
export function listLogs(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const url = new URL(request.url);
    const { limit } = pageArgs(url);
    const value = (name: string) => (url.searchParams.get(name) ?? "").trim();
    const service = LOG_SERVICES.find((name) => name === value("service"));
    if (value("service") && !service) throw new HttpError(400, "service is invalid", "VALIDATION_ERROR");
    if (value("level") && !Object.hasOwn(LEVELS, value("level"))) throw new HttpError(400, "level is invalid", "VALIDATION_ERROR");

    const matches = await matcher(ctx.db, value("tenant"), value("person"), value("request"), value("level"));
    const from = dateArg(value("from"), "from")?.getTime() ?? 0;
    const before = dateArg(value("before"), "before")?.getTime() ?? Infinity;
    const cursor = cursorArg(value("cursor"));

    const found: Found[] = [];
    let place = { time: Infinity, matched: 0 };
    let bytes = 0;
    let more = false;
    for await (const { service: source, time, text } of newestLines(service ? [service] : LOG_SERVICES, from, Math.min(before - 1, cursor?.time ?? Infinity))) {
      if (found.length === limit || bytes > MAX_READ) { more = true; break; }
      bytes += text.length;
      if (time !== place.time) place = { time, matched: 0 };
      const line = parse(text);
      if (!line || !matches(line)) continue;
      place.matched += 1;
      // Lines can share one time, so the cursor counts how many of them were shown.
      if (cursor?.time === time && place.matched <= cursor.matched) continue;
      found.push({ service: source, time, line });
    }
    return json({
      items: await describeLines(ctx.db, found),
      nextCursor: more ? `${place.time}_${place.matched}` : null,
      searchedTo: more ? new Date(place.time).toISOString() : null,
    });
  });
}

function cursorArg(value: string): { time: number; matched: number } | null {
  if (!value) return null;
  const parts = /^(\d{1,15})_(\d{1,9})$/.exec(value);
  if (!parts) throw new HttpError(400, "cursor is invalid", "VALIDATION_ERROR");
  return { time: Number(parts[1]), matched: Number(parts[2]) };
}

async function matcher(db: Db, tenant: string, person: string, request: string, level: string): Promise<(line: Line) => boolean> {
  const tenants = tenant ? new Set((await findTenants(db, tenant)).map((id) => id.toHexString())) : null;
  // A run is found by its job and by the request that queued it.
  const requests = new Set(request.split(",").filter(Boolean));
  const people = person ? await findPeople(db, person) : null;
  const users = new Set(people?.map((user) => user._id.toHexString()));
  const accounts = new Set(people?.map((user) => user.authUserId));
  return (line) =>
    (!tenants || tenants.has(text(line.organizationId)))
    && (!people || users.has(text(line.userId)) || (line.accountId !== undefined && accounts.has(text(line.accountId))))
    && (!requests.size || requests.has(text(line.requestId)) || requests.has(text(line.jobId)))
    && (!level || LEVELS[level]!.includes(text(line.level)));
}

const text = (value: unknown): string => typeof value === "string" ? value : "";

function parse(raw: string): Line | null {
  try {
    const line: unknown = JSON.parse(raw);
    return isRecord(line) ? line : null;
  } catch {
    return null; // Still being written.
  }
}

async function describeLines(db: Db, found: Found[]) {
  const ids = (name: string) => found.flatMap(({ line }) => parseObjectId(text(line[name])) ?? []);
  const [organizations, users] = await Promise.all([
    db.collection<OrganizationDoc>("organizations").find({ _id: { $in: ids("organizationId") } }).toArray(),
    db.collection<UserDoc>("users").find({ $or: [
      { _id: { $in: ids("userId") } },
      { authUserId: { $in: found.flatMap(({ line }) => text(line.accountId) || []) } },
    ] }).toArray(),
  ]);
  return found.map(({ service, time, line }) => {
    const { level, time: _time, msg, method, path, status, ms, requestId, jobId, organizationId, userId, accountId, ...rest } = line;
    const call = method ? `${text(method)} ${text(path)}` : "";
    return {
      at: new Date(time).toISOString(),
      service,
      level: text(level),
      message: text(msg) || call || text(rest.code) || "No message",
      // The page a failure happened on, when the message does not say it.
      call: msg ? call : "",
      status: typeof status === "number" ? status : null,
      ms: typeof ms === "number" ? ms : null,
      organizationId: text(organizationId) || null,
      organization: organizations.find((org) => org._id.toHexString() === organizationId)?.name ?? null,
      person: users.find((user) => userId ? user._id.toHexString() === userId : accountId && user.authUserId === accountId)?.email ?? null,
      requestId: text(requestId) || null,
      jobId: text(jobId) || null,
      details: Object.entries(rest).map(([name, value]) => ({ name, value: typeof value === "string" ? value : JSON.stringify(value) })),
    };
  });
}
