import { createHash, randomBytes } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import { isDuplicateKey } from "@/lib/features/video-processing/collections";
import { HttpError, json } from "@/lib/errors";
import { authorizeTenant, requireAuth, runTenant, withRequest } from "@/lib/middleware/tenant";
import { jsonBody } from "@/lib/modules/premises/shared";
import { activeMembershipClause, activeUserClause, type UserDoc } from "@/lib/types";
import { parseObjectId } from "@/lib/validate";
import { canonicalTimezone } from "./time";
import { configuredWhatsAppAccount, whatsappConfig, type WhatsAppConfig } from "./whatsapp-config";

export type Link = {
  _id: string;
  account: string;
  organizationId: ObjectId;
  userId: ObjectId;
  version: ObjectId;
  codeDigest?: string;
  expiresAt?: Date;
  senderKey?: string;
  verifiedBy?: string;
  verifiedAt?: Date;
  timezone?: string;
};

export const links = (db: Db) => db.collection<Link>("reportingLinks");

function digest(code: string) {
  return createHash("sha256").update(code).digest("hex");
}

function linkId(account: string, organizationId: ObjectId, userId: ObjectId) {
  return [account, organizationId.toHexString(), userId.toHexString()].join(":");
}

async function activeMember(db: Db, organizationId: ObjectId, userId: ObjectId) {
  return db.collection("memberships").findOne({
    organizationId, userId, ...activeMembershipClause(),
  }, { projection: { _id: 1 } });
}

export async function authorizeWhatsAppLink(db: Db, config: WhatsAppConfig, link: Link) {
  if (!config.organizations.has(link.organizationId.toHexString()) || link.account !== config.account) return null;
  const [user, membership] = await Promise.all([
    db.collection<UserDoc>("users").findOne({ _id: link.userId, ...activeUserClause() }),
    activeMember(db, link.organizationId, link.userId),
  ]);
  if (!user || !membership) return null;
  try {
    return await authorizeTenant(db, link.organizationId.toHexString(), {
      type: "user", userId: user._id, email: user.email,
    }, "analytics.view");
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) return null;
    throw error;
  }
}

export async function redeemLink(db: Db, config: WhatsAppConfig, senderKey: string, code: string, messageKey: string, now: Date) {
  const prior = await links(db).findOne({ account: config.account, senderKey, verifiedBy: messageKey });
  if (prior && await authorizeWhatsAppLink(db, config, prior)) return prior;
  const candidate = await links(db).findOne({
    account: config.account, codeDigest: digest(code), expiresAt: { $gt: now }, senderKey: { $exists: false },
  });
  if (!candidate || !await authorizeWhatsAppLink(db, config, candidate)) return null;
  try {
    return await links(db).findOneAndUpdate({
      _id: candidate._id, version: candidate.version, codeDigest: candidate.codeDigest,
      expiresAt: { $gt: now }, senderKey: { $exists: false },
    }, { $set: { senderKey, verifiedBy: messageKey, verifiedAt: now }, $unset: { codeDigest: "", expiresAt: "" } }, { returnDocument: "after" });
  } catch (error) {
    if (isDuplicateKey(error)) return null;
    throw error;
  }
}

export function manageLink(request: Request, orgId: string) {
  const config = whatsappConfig();
  return withRequest(request, async (ctx) => {
    if (request.method === "DELETE") {
      const actor = await requireAuth(ctx);
      const id = parseObjectId(orgId);
      if (actor.type !== "user" || !id) throw new HttpError(403, "Sign in to manage WhatsApp linking.", "USER_REQUIRED");
      const account = configuredWhatsAppAccount()?.account;
      if (account) await links(ctx.db).deleteOne({ _id: linkId(account, id, actor.userId), organizationId: id, userId: actor.userId });
      return new Response(null, { status: 204 });
    }
    return runTenant(ctx, orgId, "analytics.view", async (tenant) => {
      if (tenant.actor.type !== "user") throw new HttpError(403, "Sign in to manage WhatsApp linking.", "USER_REQUIRED");
      const id = tenant.orgId;
      const userId = tenant.actor.userId;
      if (!config || !config.organizations.has(id.toHexString()) || !await activeMember(tenant.db, id, userId)) {
        if (request.method === "GET") return json({ enabled: false });
        throw new HttpError(403, "WhatsApp reporting is unavailable for this workspace.", "WHATSAPP_UNAVAILABLE");
      }
      const scope = { _id: linkId(config.account, id, userId), organizationId: id, userId, account: config.account };
      const current = await links(tenant.db).findOne(scope);
      if (request.method === "GET" || current?.senderKey) return json({
        enabled: true, linked: Boolean(current?.senderKey), provider: config.provider,
      });
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
        throw new HttpError(415, "Send the WhatsApp opt-in as JSON.", "INVALID_CONTENT_TYPE");
      }
      const body = await jsonBody(request);
      if (body.optIn !== true) throw new HttpError(400, "Choose to receive reporting replies on WhatsApp.", "OPT_IN_REQUIRED");
      const timezone = typeof body.timezone === "string" ? canonicalTimezone(body.timezone) : null;
      const code = randomBytes(18).toString("base64url");
      const expiresAt = new Date(Date.now() + 10 * 60_000);
      try {
        await links(tenant.db).updateOne({ ...scope, senderKey: { $exists: false } }, {
          $set: { version: new ObjectId(), codeDigest: digest(code), expiresAt, ...(timezone ? { timezone } : {}) },
        }, { upsert: true });
      } catch (error) {
        if (isDuplicateKey(error)) throw new HttpError(409, "The WhatsApp account is already linked. Refresh its status.", "ALREADY_LINKED");
        throw error;
      }
      const command = "LINK " + code;
      return json({
        enabled: true, linked: false, command, expiresAt, provider: config.provider,
        ...(config.provider === "whap" ? { phoneNumber: config.publicNumber } : {
          url: "https://wa.me/" + config.publicNumber + "?text=" + encodeURIComponent(command),
        }),
      });
    });
  });
}
