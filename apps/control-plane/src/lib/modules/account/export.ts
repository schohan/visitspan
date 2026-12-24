import type { Db, ObjectId } from "mongodb";
import { HttpError } from "@/lib/errors";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { checkUserRateLimit } from "@/lib/middleware/rate-limit";
import { requireAuth, withRequest } from "@/lib/middleware/tenant";
import { iso, type ApiKeyDoc, type AuditDoc, type InviteDoc, type MembershipDoc, type OrganizationDoc, type SignInDoc, type UserDoc } from "@/lib/types";
import { parseObjectId } from "@/lib/validate";

const MAX_ACTIVITY = 10_000;

/** Everything Visitspan keeps about the signed-in person, without secrets or other people's data. */
export function exportAccount(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    if (actor.type !== "user") throw new HttpError(403, "Sign in to download your data", "INSUFFICIENT_PERMISSION");
    if (!(await checkUserRateLimit(actor.userId)).ok) throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
    const user = await ctx.db.collection<UserDoc>("users").findOne({ _id: actor.userId });
    if (!user) throw new HttpError(404, "Account not found", "NOT_FOUND");
    const data = await personalData(ctx.db, user);
    await logAudit(ctx.db, {
      organizationId: null,
      actor: { userId: user._id.toHexString(), type: "user" },
      action: "account.export",
      resourceType: "user",
      resourceId: user._id.toHexString(),
      before: null,
      after: null,
      metadata: requestMeta(request, ctx.requestId),
    });
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": 'attachment; filename="visitspan-my-data.json"',
        "cache-control": "private, no-store",
      },
    });
  });
}

async function personalData(db: Db, user: UserDoc) {
  const memberships = await db.collection<MembershipDoc>("memberships").find({ userId: user._id }).toArray();
  const invites = await db.collection<InviteDoc>("invites").find({ email: user.email }).toArray();
  const joined = memberships.flatMap((item) => item.organizationId ?? []);
  const [organizations, roles] = await Promise.all([
    db.collection<OrganizationDoc>("organizations").find({ _id: { $in: [...joined, ...invites.map((item) => item.organizationId)] } }).toArray(),
    db.collection("roles").find({ _id: { $in: [...memberships, ...invites].map((item) => item.roleId) } }).toArray(),
  ]);
  const organization = (id: ObjectId | null) => organizations.find((item) => id && item._id.equals(id))?.name ?? null;
  const role = (id: ObjectId) => String(roles.find((item) => item._id.equals(id))?.name ?? "unknown");
  const own = { organizationId: { $in: joined }, userId: user._id };
  const authId = parseObjectId(user.authUserId);

  const [sessions, signIns, activity, reports, whatsapp, apiKeys, folders] = await Promise.all([
    db.collection("session").find({ userId: { $in: authId ? [authId, user.authUserId] : [user.authUserId] } }).toArray(),
    db.collection<SignInDoc>("signIns").find({ authUserId: user.authUserId }).sort({ at: -1 }).toArray(),
    db.collection<AuditDoc>("auditLogs").find({ organizationId: { $in: [...joined, null] }, "actor.userId": user._id.toHexString() })
      .sort({ timestamp: -1 }).limit(MAX_ACTIVITY + 1).toArray(),
    db.collection("reportingAudit").find(own).sort({ createdAt: -1 }).toArray(),
    db.collection("reportingLinks").find(own).toArray(),
    db.collection<ApiKeyDoc>("apiKeys").find({ organizationId: { $in: joined }, createdBy: user._id }).toArray(),
    db.collection("folderConnections").find({ organizationId: { $in: joined }, owner: user._id }).toArray(),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    account: { id: user._id.toHexString(), name: user.name, email: user.email, createdAt: iso(user.createdAt), updatedAt: iso(user.updatedAt) },
    memberships: memberships.map((item) => ({
      organization: organization(item.organizationId), role: role(item.roleId), status: item.status, joinedAt: iso(item.createdAt),
    })),
    invitations: invites.map((item) => ({
      organization: organization(item.organizationId), role: role(item.roleId), sentAt: iso(item.createdAt), acceptedAt: iso(item.acceptedAt),
    })),
    sessions: sessions.map((item) => ({
      startedAt: item.createdAt ?? null, expiresAt: item.expiresAt ?? null, ipAddress: item.ipAddress ?? null, browser: item.userAgent ?? null,
    })),
    signIns: signIns.map((item) => ({ at: iso(item.at), ipAddress: item.ip, browser: item.userAgent })),
    activity: activity.slice(0, MAX_ACTIVITY).map((item) => ({
      at: iso(item.timestamp), organization: organization(item.organizationId), action: item.action,
      resourceType: item.resourceType, resourceId: item.resourceId, ipAddress: item.metadata.ip, browser: item.metadata.userAgent,
    })),
    olderActivityLeftOut: activity.length > MAX_ACTIVITY,
    reportsAsked: reports.map((item) => ({ at: item.createdAt, organization: organization(item.organizationId), channel: item.channel, metric: item.metric })),
    whatsappConnections: whatsapp.map((item) => ({
      organization: organization(item.organizationId), connectedAt: item.verifiedAt ?? null, timezone: item.timezone ?? null,
    })),
    apiKeys: apiKeys.map((item) => ({
      organization: organization(item.organizationId), name: item.name, prefix: item.prefix, createdAt: iso(item.createdAt), revokedAt: iso(item.revokedAt),
    })),
    folderConnections: folders.map((item) => ({ organization: organization(item.organizationId), createdAt: item.createdAt ?? null, emailAlert: item.emailAlert ?? null })),
  };
}
