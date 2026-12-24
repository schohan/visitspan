import { emailEnabled, mailConfig, sendMail } from "@/lib/mail";
import { ObjectId, type Db } from "mongodb";
import { HttpError, json, safeErrorMessage } from "@/lib/errors";
import { logError } from "@/lib/log";
import { auditMutation, authorizeTenant, refuseWhileActing, runTenant, withRequest } from "@/lib/middleware/tenant";
import { consume } from "@/lib/middleware/rate-limit";
import { generateApiKey, hashApiKey } from "@/lib/modules/apikey/keys";
import { findCameraForOrg } from "@/lib/features/video-processing/intake";
import { receiveFile } from "@/lib/features/video-processing/receive";
import { isRecord, readJson, requireObjectId } from "@/lib/validate";
import { activeUserClause, type UserDoc } from "@/lib/types";
import { receiveVideos } from "./videos";

type Connection = {
  _id: ObjectId;
  organizationId: ObjectId;
  cameraId: ObjectId;
  owner: ObjectId;
  digest: string;
  createdAt: Date;
  alertMinutes?: number;
  emailAlert?: boolean;
  mailedFor?: Date;
  lastSeen?: Date;
  lastUpload?: Date;
  lastLateArrival?: Date;
  pending?: number;
  failed?: number;
  folderError?: boolean;
};
const connections = (db: Db) => db.collection<Connection>("folderConnections");

export const thresholds = [0, 30, 60, 120, 360, 720, 1440, 2880];

export function uploadOverdue(link: Pick<Connection, "lastUpload" | "createdAt" | "alertMinutes">, now: number) {
  const minutes = link.alertMinutes ?? 0;
  return minutes > 0 && now - (link.lastUpload ?? link.createdAt).getTime() >= minutes * 60000;
}

export function manageConnections(request: Request, orgId: string) {
  return withRequest(request, ctx => runTenant(ctx, orgId, "camera.manage", async tenant => {
    if (tenant.actor.type !== "user" || !tenant.permissions.has("apikey.create") || !tenant.permissions.has("apikey.revoke")) {
      throw new HttpError(403, "Connection administrator required", "FORBIDDEN");
    }
    const store = connections(ctx.db);
    const organizationId = tenant.orgId;
    if (request.method === "GET") {
      const items = await store.find({ organizationId }, { projection: { digest: 0, mailedFor: 0 } }).sort({ _id: -1 }).toArray();
      const response = json({ items: items.map(({ owner, ...item }) => ({ ...item, canEmail: emailEnabled() && owner.equals(tenant.actor.userId), overdue: uploadOverdue(item, Date.now()) })) });
      response.headers.set("cache-control", "private, no-store");
      return response;
    }
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Invalid request", "INVALID_BODY");
    if (request.method === "PATCH") {
      const id = requireObjectId(String(body.id), "INVALID_CONNECTION");
      if (typeof body.emailAlert === "boolean") {
        const emailAlert = body.emailAlert;
        if (emailAlert && (!emailEnabled() || !await verifiedOwner(ctx.db, tenant.actor.userId))) {
          throw new HttpError(403, "Verify your email before turning on alerts", "VERIFY_EMAIL");
        }
        const result = await store.updateOne({ organizationId, _id: id, owner: tenant.actor.userId }, { $set: { emailAlert } });
        if (!result.matchedCount) throw new HttpError(403, "Only the owner can set email alerts", "FORBIDDEN");
        await auditMutation(tenant, "connection.email", "connection", id.toHexString(), null, { emailAlert });
        return json({ emailAlert });
      }
      const alertMinutes = body.alertMinutes;
      if (typeof alertMinutes !== "number" || !thresholds.includes(alertMinutes)) {
        throw new HttpError(400, "Choose a valid interval", "INVALID_INTERVAL");
      }
      const before = await store.findOneAndUpdate({ organizationId, _id: id }, { $set: { alertMinutes } });
      if (!before) throw new HttpError(404, "Connection not found", "NOT_FOUND");
      await auditMutation(tenant, "connection.alert", "connection", id.toHexString(), { alertMinutes: before.alertMinutes ?? 0 }, { alertMinutes });
      return json({ alertMinutes });
    }
    if (request.method === "DELETE") {
      const id = requireObjectId(String(body.id), "INVALID_CONNECTION");
      const result = await store.deleteOne({ organizationId, _id: id });
      if (!result.deletedCount) throw new HttpError(404, "Connection not found", "NOT_FOUND");
      await auditMutation(tenant, "connection.revoke", "connection", id.toHexString(), null, null);
      return json({ revoked: true });
    }
    refuseWhileActing(tenant);
    const cameraId = requireObjectId(String(body.cameraId), "INVALID_CAMERA_ID");
    const camera = await findCameraForOrg(ctx.db, organizationId, cameraId);
    if (camera?.status !== "active") throw new HttpError(404, "Choose an active camera", "CAMERA_NOT_FOUND");
    const { raw, hashedKey } = generateApiKey();
    const _id = new ObjectId();
    await store.insertOne({ _id, organizationId, cameraId, owner: tenant.actor.userId, digest: hashedKey, createdAt: new Date() });
    await auditMutation(tenant, "connection.create", "connection", _id.toHexString(), null, { cameraId });
    const response = json({ token: _id + "." + raw }, 201);
    response.headers.set("cache-control", "no-store");
    return response;
  }));
}

export function syncFolder(request: Request, orgId: string) {
  return withRequest(request, async ctx => {
    const match = /^Bearer ([a-f0-9]{24})\.(vs_[\w-]+)$/.exec(request.headers.get("authorization") ?? "");
    const store = connections(ctx.db);
    const organizationId = requireObjectId(orgId);
    const link = match && await store.findOne({ organizationId, _id: new ObjectId(match[1]), digest: hashApiKey(match[2]!) });
    if (!link) throw new HttpError(401, "Invalid connection", "UNAUTHORIZED");
    const user = await ctx.db.collection<UserDoc>("users").findOne({ _id: link.owner, ...activeUserClause() });
    if (!user) throw new HttpError(403, "Inactive owner", "FORBIDDEN");
    const access = await authorizeTenant(ctx.db, orgId, { type: "user", userId: user._id, email: user.email }, "camera.manage");
    if (!access.permissions.has("apikey.create") || !access.permissions.has("apikey.revoke")) throw new HttpError(403, "Inactive connection", "FORBIDDEN");
    if (!(await consume("sync:" + link._id, 30, 60000)).ok) throw new HttpError(429, "Retry later", "RATE_LIMITED");
    const filter = { organizationId, _id: link._id };
    const length = Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(length) || length < 1 || length > (request.method === "POST" ? 1024 : 64 * 1024 * 1024)) {
      throw new HttpError(413, "Invalid content length", "SIZE_LIMIT");
    }
    if (request.method === "POST") {
      const body = await readJson(request);
      if (!isRecord(body) || !Number.isSafeInteger(body.pending) || !Number.isSafeInteger(body.failed)
        || Number(body.pending) < 0 || Number(body.failed) < 0) throw new HttpError(400, "Invalid counts", "BAD_STATUS");
      await store.updateOne(filter, { $set: { lastSeen: new Date(), pending: Number(body.pending), failed: Number(body.failed), folderError: body.folderError === true } });
      return json({ ok: true });
    }
    const filename = new URLSearchParams("name=" + (request.headers.get("x-file-name") ?? "")).get("name") ?? "";
    if (!/^[^/\\\x00-\x1f]{1,240}\.(mp4|mov)$/i.test(filename)) throw new HttpError(400, "Invalid filename", "BAD_FILE");
    const fields: Record<string, string> = {
      cameraId: link.cameraId.toHexString(),
      fileLastModified: request.headers.get("x-file-modified") ?? "",
    };
    const actor = { type: "apikey" as const, apiKeyId: link._id, grants: [], userId: user._id, email: user.email };
    const result = await receiveFile(request, filename, length, (file) => receiveVideos({ ...ctx, ...access, actor }, {
      files: [file],
      field: (name) => fields[name] ?? null,
      fields: (name) => fields[name] === undefined ? [] : [fields[name]],
    }));
    if (!result.ok) return json({ accepted: false }, result.status);
    const { items } = await result.json();
    const now = new Date();
    // Remember a recovered gap even when the workspace was closed at the deadline.
    if (items[0]?.created) {
      await store.updateOne(filter, [{ $set: {
        lastSeen: { $max: ["$lastSeen", now] },
        lastUpload: { $max: ["$lastUpload", now] },
        lastLateArrival: { $cond: [
          { $and: [
            { $gt: ["$alertMinutes", 0] },
            { $gte: [{ $subtract: [now, { $ifNull: ["$lastUpload", "$createdAt"] }] }, { $multiply: ["$alertMinutes", 60000] }] },
          ] },
          now, "$lastLateArrival",
        ] },
      } }]);
    } else {
      await store.updateOne(filter, { $max: { lastSeen: now } });
    }
    return json({ accepted: true }, 201);
  });
}

async function verifiedOwner(db: Db, id: ObjectId) {
  const user = await db.collection<UserDoc>("users").findOne({ _id: id, ...activeUserClause() });
  if (!user || !ObjectId.isValid(user.authUserId)) return null;
  const account = await db.collection("user").findOne({
    _id: new ObjectId(user.authUserId), email: user.email, emailVerified: true,
  });
  return account ? user : null;
}

const mailTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });

export async function deliverUploadAlerts(db: Db, organizationId: ObjectId, now: Date) {
  if (!emailEnabled()) return;
  const store = connections(db);
  for await (const link of store.find({ organizationId, emailAlert: true, alertMinutes: { $gt: 0 } })) {
    const since = link.lastUpload ?? link.createdAt;
    if (!uploadOverdue(link, now.getTime()) || link.mailedFor?.getTime() === since.getTime()) continue;
    try {
      const owner = await verifiedOwner(db, link.owner);
      if (!owner) continue;
      const access = await authorizeTenant(db, organizationId.toHexString(), {
        type: "user", userId: owner._id, email: owner.email,
      }, "camera.manage");
      if (!access.permissions.has("apikey.create") || !access.permissions.has("apikey.revoke")) continue;
      const key = { organizationId, _id: link._id, emailAlert: true, alertMinutes: link.alertMinutes,
        lastUpload: link.lastUpload ?? { $exists: false }, mailedFor: { $ne: since } };
      if (!await store.findOne(key)) continue;
      const url = mailConfig().origin + "/app?org=" + organizationId + "&view=connections";
      await sendMail(owner.email, "Visitspan recording overdue", {
        heading: "A recording is overdue",
        body: `Connection ${link._id.toHexString().slice(-6)} has received no new recording since ${mailTime.format(since)} UTC. Check the recorder schedule and sync client.`,
        action: { label: "View connections", url },
        note: "You can turn off these email alerts in Connections.",
      }, "overdue-" + link._id + "-" + since.getTime());
      await store.updateOne(key, { $set: { mailedFor: since } });
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 403)) {
        logError({ msg: "could not deliver upload alert", organizationId: organizationId.toHexString(), connectionId: link._id.toHexString(), error: safeErrorMessage(error) });
      }
    }
  }
}
