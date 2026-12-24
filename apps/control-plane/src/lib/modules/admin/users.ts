import { ObjectId, type Db, type Filter } from "mongodb";
import { getAuth, signOutEverywhere } from "@/lib/auth";
import { HttpError, json } from "@/lib/errors";
import { emailEnabled, mailConfig } from "@/lib/mail";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { isSuperadmin, requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { grantSuperadmin, removeSuperadmin } from "@/lib/modules/admin/superadmins";
import { describeActivity } from "@/lib/modules/admin/activity";
import { describeMembers } from "@/lib/modules/membership/service";
import { iso, type AuditDoc, type MembershipDoc, type OrganizationDoc, type SignInDoc, type UserDoc } from "@/lib/types";
import { isRecord, pageArgs, parseObjectId, readJson, requireObjectId, searchPattern } from "@/lib/validate";

const RECENT = 20;

const ACTIONS = {
  suspend: "user.suspend",
  reactivate: "user.reactivate",
  sign_out: "user.sign_out",
  reset_password: "user.password_reset_request",
  add_superadmin: "user.superadmin_add",
  remove_superadmin: "user.superadmin_remove",
} as const;

export function listUsers(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const url = new URL(request.url);
    const { limit, cursor } = pageArgs(url);
    const filter: Filter<UserDoc> = { deletedAt: null };
    if (cursor) filter._id = { $gt: cursor };
    const pattern = searchPattern(url.searchParams.get("q"));
    if (pattern) filter.$or = [{ name: pattern }, { email: pattern }];
    const status = url.searchParams.get("status");
    if (status === "active") filter.suspendedAt = null;
    if (status === "suspended") filter.suspendedAt = { $type: "date" };

    const users = await ctx.db.collection<UserDoc>("users").find(filter).sort({ _id: 1 }).limit(limit).toArray();
    const memberships = await ctx.db.collection<MembershipDoc>("memberships")
      .find({ userId: { $in: users.map((user) => user._id) }, teamId: null, status: { $ne: "deleted" } }).toArray();
    const [organizations, roles] = await Promise.all([
      ctx.db.collection<OrganizationDoc>("organizations").find({ _id: { $in: memberships.flatMap((item) => item.organizationId ?? []) } }).toArray(),
      ctx.db.collection("roles").find({ _id: { $in: memberships.map((item) => item.roleId) } }).toArray(),
    ]);
    const roleOf = (item: MembershipDoc) => String(roles.find((role) => role._id.equals(item.roleId))?.name ?? "unknown");

    return json({
      items: users.map((user) => {
        const own = memberships.filter((item) => item.userId.equals(user._id));
        const membership = own.find((item) => item.organizationId);
        const organization = membership && organizations.find((org) => org._id.equals(membership.organizationId!));
        return {
          id: user._id.toHexString(),
          name: user.name,
          email: user.email,
          createdAt: iso(user.createdAt),
          suspendedAt: iso(user.suspendedAt),
          superadmin: own.some((item) => !item.organizationId && item.status === "active" && roleOf(item) === "superadmin"),
          membership: membership && organization
            ? { organizationId: organization._id.toHexString(), organization: organization.name, role: roleOf(membership), status: membership.status }
            : null,
        };
      }),
      nextCursor: users.length === limit ? users[users.length - 1]?._id.toHexString() ?? null : null,
      canEmail: emailEnabled(),
    });
  });
}

/** One person: where they belong, their latest sign-ins, and what was changed for them or by them. */
export function getUser(request: Request, userIdParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const user = await findUser(ctx.db, userIdParam);
    const id = user._id.toHexString();
    const authId = parseObjectId(user.authUserId);
    const memberships = await ctx.db.collection<MembershipDoc>("memberships").find({ userId: user._id }).sort({ _id: 1 }).toArray();
    const audit = (filter: Filter<AuditDoc>) =>
      ctx.db.collection<AuditDoc>("auditLogs").find(filter).sort({ timestamp: -1 }).limit(RECENT).toArray();

    const byOrganization = [...new Set(memberships.flatMap((item) => item.status !== "deleted" && item.organizationId ? item.organizationId.toHexString() : []))];
    const [superadmin, organizations, places, signIns, sessions, about, by] = await Promise.all([
      isSuperadmin(ctx.db, user._id),
      ctx.db.collection<OrganizationDoc>("organizations").find({ _id: { $in: byOrganization.map((item) => new ObjectId(item)) } }).toArray(),
      Promise.all(byOrganization.map(async (item) => ({
        organizationId: item,
        rows: await describeMembers(ctx.db, new ObjectId(item), memberships.filter((row) => row.status !== "deleted" && row.organizationId?.equals(item))),
      }))),
      ctx.db.collection<SignInDoc>("signIns").find({ authUserId: user.authUserId }).sort({ at: -1 }).limit(RECENT).toArray(),
      ctx.db.collection("session").countDocuments({
        userId: { $in: authId ? [authId, user.authUserId] : [user.authUserId] }, expiresAt: { $gt: new Date() },
      }),
      audit({ resourceId: { $in: [id, ...memberships.map((item) => item._id.toHexString())] } }),
      audit({ "actor.userId": id, "actor.type": { $ne: "system" } }),
    ]);
    return json({
      user: { id, name: user.name, email: user.email, createdAt: iso(user.createdAt), suspendedAt: iso(user.suspendedAt), superadmin },
      memberships: places.flatMap(({ organizationId, rows }) => rows.map(({ role, team, status }) => ({
        organizationId, organization: organizations.find((org) => org._id.equals(organizationId))?.name ?? "Deleted organization", role, team, status,
      }))),
      signIns: signIns.map((item) => ({ at: iso(item.at), ip: item.ip, userAgent: item.userAgent })),
      sessions,
      about: await describeActivity(ctx.db, about),
      by: await describeActivity(ctx.db, by),
      canEmail: emailEnabled(),
    });
  });
}

async function findUser(db: Db, userIdParam: string): Promise<UserDoc> {
  const user = await db.collection<UserDoc>("users").findOne({ _id: requireObjectId(userIdParam, "INVALID_USER_ID"), deletedAt: null });
  if (!user) throw new HttpError(404, "User not found", "USER_NOT_FOUND");
  return user;
}

export function changeUser(request: Request, userIdParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const body = await readJson(request);
    const action = isRecord(body) ? (Object.keys(ACTIONS) as (keyof typeof ACTIONS)[]).find((item) => item === body.action) : undefined;
    if (!action) throw new HttpError(400, "Unknown user action", "VALIDATION_ERROR");
    const users = ctx.db.collection<UserDoc>("users");
    const user = await findUser(ctx.db, userIdParam);

    const wasSuperadmin = await isSuperadmin(ctx.db, user._id);
    let superadmin = wasSuperadmin;
    if (action === "add_superadmin") {
      if (user.suspendedAt) throw new HttpError(409, "Reactivate this account first", "ACCOUNT_SUSPENDED");
      await grantSuperadmin(ctx.db, user._id);
      superadmin = true;
    }
    if (action === "remove_superadmin") {
      if (!wasSuperadmin) throw new HttpError(409, "This person is not a superadmin", "NOT_SUPERADMIN");
      await removeSuperadmin(ctx.db, user._id);
      superadmin = false;
    }

    let suspendedAt = user.suspendedAt ?? null;
    if (action === "suspend") {
      // Otherwise the platform could end up with nobody able to run it.
      if (wasSuperadmin) throw new HttpError(409, "A superadmin cannot be suspended", "SUPERADMIN_PROTECTED");
      suspendedAt ??= new Date();
    }
    if (action === "reactivate") suspendedAt = null;
    if (action === "suspend" || action === "reactivate") {
      await users.updateOne({ _id: user._id }, { $set: { suspendedAt, updatedAt: new Date() } });
    }
    // Suspended first, then signed out, so no session can start in between.
    if (action === "suspend" || action === "sign_out") await signOutEverywhere(user.authUserId);
    if (action === "reset_password") {
      if (!emailEnabled()) throw new HttpError(409, "Email is off. Use `visitspan pass reset` on the server.", "EMAIL_DISABLED");
      if (user.suspendedAt) throw new HttpError(409, "Reactivate this account first", "ACCOUNT_SUSPENDED");
      await (await getAuth()).api.requestPasswordReset({ body: { email: user.email, redirectTo: `${mailConfig().origin}/recover` } });
    }

    await logAudit(ctx.db, {
      organizationId: null,
      actor: { userId: actor.userId.toHexString(), type: "user" },
      action: ACTIONS[action],
      resourceType: "user",
      resourceId: user._id.toHexString(),
      before: { suspendedAt: iso(user.suspendedAt), superadmin: wasSuperadmin },
      after: { suspendedAt: iso(suspendedAt), superadmin },
      metadata: requestMeta(ctx.request, ctx.requestId),
    });
    return json({ user: { id: user._id.toHexString(), suspendedAt: iso(suspendedAt), superadmin } });
  });
}
