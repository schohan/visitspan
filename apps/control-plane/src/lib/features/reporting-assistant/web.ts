import type { ObjectId } from "mongodb";
import { isDuplicateKey } from "@/lib/features/video-processing/collections";
import { HttpError, json } from "@/lib/errors";
import { runTenant, withRequest } from "@/lib/middleware/tenant";
import { PremisesCollections } from "@/lib/modules/premises/documents";
import { jsonBody } from "@/lib/modules/premises/shared";
import { parseObjectId } from "@/lib/validate";
import { answerReport } from "./assistant";
import { metrics, type PendingRequest } from "./contracts";
import { runReport } from "./reports";
import { canonicalTimezone } from "./time";

type Conversation = {
  _id: string;
  organizationId: ObjectId;
  userId: ObjectId;
  pending?: PendingRequest;
  expiresAt: Date;
  lease?: string;
  leaseUntil?: Date;
};

export function webTurn(request: Request, orgId: string) {
  return withRequest(request, (ctx) => runTenant(ctx, orgId, "analytics.view", async (tenant) => {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
      throw new HttpError(415, "Send the report question as JSON.", "INVALID_CONTENT_TYPE");
    }
    const body = await jsonBody(request);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > 1000 || typeof body.conversationId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.conversationId)) {
      throw new HttpError(400, "Enter a report question of up to 1,000 characters.", "INVALID_TURN");
    }
    const now = new Date();
    const scope = {
      _id: tenant.orgId.toHexString() + ":" + tenant.actor.userId.toHexString() + ":" + body.conversationId.toLowerCase(),
      organizationId: tenant.orgId,
      userId: tenant.actor.userId,
    };
    const conversations = tenant.db.collection<Conversation>("reportingConversations");
    const lease = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + 20 * 60_000);
    let state: Conversation | null;
    try {
      state = await conversations.findOneAndUpdate({
        ...scope, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
      }, { $set: { lease, expiresAt, leaseUntil: new Date(now.getTime() + 90_000) } }, { upsert: true });
    } catch (error) {
      if (isDuplicateKey(error)) throw new HttpError(409, "A reporting reply is still being prepared.", "TURN_IN_PROGRESS");
      throw error;
    }
    try {
      const timezone = typeof body.timezone === "string" ? canonicalTimezone(body.timezone) : null;
      const previous = state && state.expiresAt > now ? state.pending ?? null : null;
      const result = await answerReport(tenant.db, tenant.org, {
        text, receivedAt: now, previous, preferences: timezone ? { timezone } : undefined,
      }, tenant.actor.userId, "web");
      if (result.pending) await conversations.updateOne({ ...scope, lease }, { $set: { pending: result.pending } });
      else await conversations.deleteOne({ ...scope, lease });
      return json(result.reply);
    } finally {
      await conversations.updateOne({ ...scope, lease }, { $unset: { lease: "", leaseUntil: "" } });
    }
  }));
}

function utcDate(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return null;
  return parsed.toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z") ? parsed : null;
}

export function queryReport(request: Request, orgId: string) {
  return withRequest(request, (ctx) => runTenant(ctx, orgId, "analytics.view", async (tenant) => {
    const body = await jsonBody(request);
    const metric = metrics.find((metric) => metric === body.metric);
    const from = utcDate(body.from);
    const until = utcDate(body.until);
    const threshold = body.thresholdSeconds;
    const validThreshold = typeof threshold === "number" && Number.isFinite(threshold) && threshold > 0;
    const locationId = body.locationId === null ? null : typeof body.locationId === "string" ? parseObjectId(body.locationId) : null;
    if (!metric || !from || !until || until <= from || until.getTime() - from.getTime() > 367 * 86_400_000 ||
      (body.locationId !== null && !locationId) || (metric === "longVisits" && !validThreshold) ||
      (body.inclusive !== undefined && typeof body.inclusive !== "boolean")) {
      throw new HttpError(400, "Provide a supported metric, UTC date range, and location ID or null for all locations.", "INVALID_REPORT");
    }
    if (locationId && !await tenant.db.collection(PremisesCollections.locations).findOne({
      _id: locationId, organizationId: tenant.orgId, status: "active",
    })) throw new HttpError(404, "Location not found.", "LOCATION_NOT_FOUND");
    const query = {
      metric, from, until, locationId,
      ...(metric === "longVisits" && validThreshold ? { thresholdSeconds: threshold, inclusive: body.inclusive === true } : {}),
    };
    return json({ ...query, ...await runReport(tenant.db, tenant.orgId, query) });
  }));
}
