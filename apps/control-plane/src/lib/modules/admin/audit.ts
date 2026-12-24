import { ObjectId, type Db, type Filter } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { describeActivity } from "@/lib/modules/admin/activity";
import type { AuditDoc, MembershipDoc, OrganizationDoc, UserDoc } from "@/lib/types";
import { isRecord, pageArgs, parseObjectId, searchPattern } from "@/lib/validate";

const MAX_MATCHES = 100;
const MAX_VALUE = 300;

/**
 * What the platform manages, so its values are shown. Everything else belongs to a tenant's workspace and
 * can describe guests and staff, so only the names of the changed fields are shown.
 */
const SHOWN_VALUES = new Set(["organization", "user", "membership", "invite", "team", "billingAccount", "discountCode", "systemConfig", "apiKey"]);

/** Changes in every tenant and on the platform, newest first. */
export function listAudit(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const url = new URL(request.url);
    const { limit } = pageArgs(url);
    const value = (name: string) => (url.searchParams.get(name) ?? "").trim();
    const all: Filter<AuditDoc>[] = [];

    if (value("tenant")) all.push({ organizationId: { $in: await findTenants(ctx.db, value("tenant")) } });
    if (value("person")) all.push(await byOrAbout(ctx.db, value("person")));
    if (value("action")) all.push({ action: value("action") });
    const from = dateArg(value("from"), "from");
    const before = dateArg(value("before"), "before");
    if (from) all.push({ timestamp: { $gte: from } });
    if (before) all.push({ timestamp: { $lt: before } });
    if (value("cursor")) all.push(after(value("cursor")));

    const logs = ctx.db.collection<AuditDoc>("auditLogs");
    const [rows, actions] = await Promise.all([
      logs.find(all.length ? { $and: all } : {}).sort({ timestamp: -1, _id: -1 }).limit(limit).toArray(),
      logs.distinct("action"),
    ]);
    const last = rows.length === limit ? rows[rows.length - 1] : undefined;
    return json({
      items: await describeEntries(ctx.db, rows),
      actions: actions.sort(),
      nextCursor: last ? `${last.timestamp.getTime()}_${last._id.toHexString()}` : null,
    });
  });
}

function dateArg(value: string, field: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `${field} is not a date`, "VALIDATION_ERROR");
  return date;
}

/** The entries after the last one shown. Several can share one time, so the id settles their order. */
function after(cursor: string): Filter<AuditDoc> {
  const [time, rawId] = cursor.split("_");
  const at = new Date(Number(time));
  const id = parseObjectId(rawId ?? "");
  if (!time || Number.isNaN(at.getTime()) || !id) throw new HttpError(400, "cursor is invalid", "VALIDATION_ERROR");
  return { timestamp: { $lte: at }, $or: [{ timestamp: { $lt: at } }, { timestamp: at, _id: { $lt: id } }] };
}

/** An exact organization ID means that tenant alone. Anything else matches part of a name or ID. */
async function findTenants(db: Db, text: string): Promise<ObjectId[]> {
  const organizations = db.collection<OrganizationDoc>("organizations");
  const exact = await organizations.findOne({ slug: text.toLowerCase() });
  if (exact) return [exact._id];
  const pattern = searchPattern(text)!;
  const found = await organizations.find({ $or: [{ name: pattern }, { slug: pattern }] }).limit(MAX_MATCHES + 1).toArray();
  return narrow(found, "tenants");
}

/** What a person did, and what was done to their account or memberships. */
async function byOrAbout(db: Db, text: string): Promise<Filter<AuditDoc>> {
  const users = db.collection<UserDoc>("users");
  const exact = await users.findOne({ email: text.toLowerCase() });
  const pattern = searchPattern(text)!;
  const people = exact ? [exact._id]
    : narrow(await users.find({ $or: [{ name: pattern }, { email: pattern }] }).limit(MAX_MATCHES + 1).toArray(), "people");
  const memberships = await db.collection<MembershipDoc>("memberships").find({ userId: { $in: people } }).project<{ _id: ObjectId }>({ _id: 1 }).toArray();
  const ids = people.map((id) => id.toHexString());
  return { $or: [
    { "actor.userId": { $in: ids }, "actor.type": { $ne: "system" } },
    { resourceId: { $in: [...ids, ...memberships.map((item) => item._id.toHexString())] } },
  ] };
}

function narrow(found: { _id: ObjectId }[], what: string): ObjectId[] {
  if (found.length > MAX_MATCHES) throw new HttpError(400, `More than ${MAX_MATCHES} ${what} match. Type more of the name.`, "TOO_MANY_MATCHES");
  return found.map((item) => item._id);
}

async function describeEntries(db: Db, rows: (AuditDoc & { _id: ObjectId })[]) {
  const ids = rows.flatMap((row) => row.resourceType === "user" || row.resourceType === "membership" ? parseObjectId(row.resourceId) ?? [] : []);
  const [activity, memberships] = await Promise.all([
    describeActivity(db, rows),
    db.collection<MembershipDoc>("memberships").find({ _id: { $in: ids } }).toArray(),
  ]);
  const people = await db.collection<UserDoc>("users").find({ _id: { $in: [...ids, ...memberships.map((item) => item.userId)] } }).toArray();
  return rows.map((row, index) => {
    const userId = memberships.find((item) => item._id.toHexString() === row.resourceId)?.userId.toHexString() ?? row.resourceId;
    const shown = SHOWN_VALUES.has(row.resourceType);
    return {
      id: row._id.toHexString(),
      ...activity[index]!,
      organizationId: row.organizationId?.toHexString() ?? null,
      viaApiKey: row.actor.type === "apikey",
      about: people.find((user) => user._id.toHexString() === userId)?.email ?? null,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      valuesHidden: !shown,
      changes: changesIn(row.before, row.after, shown),
      ip: row.metadata.ip,
      userAgent: row.metadata.userAgent,
      requestId: row.metadata.correlationId,
    };
  });
}

/** The fields that differ. Without `shown`, only the names of the top-level ones. */
function changesIn(before: unknown, after: unknown, shown: boolean) {
  const [old, next] = [fields(before, shown), fields(after, shown)];
  return [...new Set([...old.keys(), ...next.keys()])]
    .filter((field) => field !== "updatedAt" && old.get(field) !== next.get(field))
    .map((field) => ({ field, before: shown ? clip(old.get(field)) : null, after: shown ? clip(next.get(field)) : null }));
}

/** Each field as text. With `deep`, a nested field gets a dotted name. */
function fields(value: unknown, deep: boolean, prefix = "", found = new Map<string, string>()): Map<string, string> {
  if (!isRecord(value)) return found;
  for (const [key, item] of Object.entries(value)) {
    if (item === null || item === undefined) continue;
    if (deep && isRecord(item) && Object.getPrototypeOf(item) === Object.prototype) fields(item, deep, `${prefix}${key}.`, found);
    else found.set(prefix + key, typeof item === "string" ? item : JSON.stringify(item));
  }
  return found;
}

const clip = (text: string | undefined): string | null =>
  text === undefined ? null : text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text;
