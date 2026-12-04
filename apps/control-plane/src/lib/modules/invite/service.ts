import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { logInfo } from "@/lib/log";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { checkUserRateLimit } from "@/lib/middleware/rate-limit";
import { auditMutation, requireAuth, runTenant, withRequest } from "@/lib/middleware/tenant";
import { generateInviteToken } from "@/lib/modules/apikey/keys";
import { assertSeatAvailable, syncSeats } from "@/lib/modules/billing/seats";
import { assertCanJoinOrganization } from "@/lib/modules/membership/service";
import {
  ASSIGNABLE_ROLES,
  publicMembership,
  roleName,
  type InviteDoc,
  type MembershipDoc,
  type OrganizationDoc,
  type RoleName,
  type UserDoc,
} from "@/lib/types";
import { isRecord, readJson, requireEmail, requireObjectId } from "@/lib/validate";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createInvite(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.invite", async (tenant) => {
      const body = await readJson(request);
      if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
      const email = requireEmail(body.email);
      const role = typeof body.role === "string" ? body.role : "org_member";
      if (!isAssignable(role)) throw new HttpError(400, "Unknown role", "ROLE_NOT_FOUND");
      const teamId = body.teamId === undefined || body.teamId === null ? null : requireObjectId(String(body.teamId), "INVALID_TEAM_ID");
      if ((role === "team_admin" || role === "team_member") && !teamId) {
        throw new HttpError(400, "teamId is required for a team role", "VALIDATION_ERROR");
      }
      if (teamId) {
        const team = await tenant.db.collection("teams").findOne({ _id: teamId, organizationId: tenant.orgId });
        if (!team) throw new HttpError(404, "Team not found", "TEAM_NOT_FOUND");
      }
      const roleDoc = await tenant.db.collection("roles").findOne({ name: role });
      if (!roleDoc) throw new HttpError(400, "Unknown role", "ROLE_NOT_FOUND");
      await assertSeatAvailable(tenant.db, tenant.orgId, email);
      const created = await insertInvite(tenant.db, {
        organizationId: tenant.orgId,
        email,
        roleId: roleDoc._id,
        teamId,
        createdBy: tenant.actor.userId,
      });
      if (process.env.NODE_ENV !== "production") {
        const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
        logInfo({ msg: "invite_created", inviteUrl: `${base}${created.acceptPath}` });
      }
      await auditMutation(tenant, "invite.create", "invite", created.id, null, {
        email,
        role,
        acceptPath: created.acceptPath,
      });
      return json({ invite: { id: created.id, email, role, expiresAt: created.expiresAt, acceptPath: created.acceptPath } }, 201);
    }),
  );
}

export function acceptInvite(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    const limited = await checkUserRateLimit(actor.userId);
    if (!limited.ok) throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!token) throw new HttpError(400, "token is required", "VALIDATION_ERROR");
    const invite = await ctx.db.collection<InviteDoc>("invites").findOne({ token });
    if (!invite) throw new HttpError(404, "Invite not found", "INVITE_NOT_FOUND");
    if (invite.acceptedAt) throw new HttpError(400, "Invite already used", "INVITE_USED");
    if (invite.expiresAt.getTime() <= Date.now()) throw new HttpError(400, "Invite expired", "INVITE_EXPIRED");
    if (invite.email !== actor.email) throw new HttpError(403, "Invite email does not match this account", "EMAIL_MISMATCH");

    const org = await ctx.db.collection<OrganizationDoc>("organizations").findOne({
      _id: invite.organizationId,
      organizationId: invite.organizationId,
    });
    if (!org) throw new HttpError(404, "Organization not found", "ORG_NOT_FOUND");
    if (org.status !== "active") throw new HttpError(403, "Organization is not active", "ORG_UNAVAILABLE");

    const user = await ctx.db.collection<UserDoc>("users").findOne({ _id: actor.userId });
    if (!user) throw new HttpError(401, "Sign in required", "UNAUTHORIZED");
    await assertCanJoinOrganization(ctx.db, user._id, invite.organizationId);
    await assertSeatAvailable(ctx.db, invite.organizationId, user.email);

    const now = new Date();
    const existing = await ctx.db.collection<MembershipDoc>("memberships").findOne({
      userId: user._id,
      organizationId: invite.organizationId,
      teamId: invite.teamId,
    });
    let membershipId: ObjectId;
    if (existing && existing.status !== "deleted" && !existing.deletedAt) {
      throw new HttpError(409, "Already a member", "ALREADY_MEMBER");
    }
    if (existing) {
      membershipId = existing._id;
      await ctx.db.collection<MembershipDoc>("memberships").updateOne(
        { _id: existing._id, organizationId: invite.organizationId },
        { $set: { roleId: invite.roleId, status: "active", deletedAt: null, updatedAt: now } },
      );
    } else {
      membershipId = new ObjectId();
      await ctx.db.collection<MembershipDoc>("memberships").insertOne({
        _id: membershipId,
        userId: user._id,
        organizationId: invite.organizationId,
        teamId: invite.teamId,
        roleId: invite.roleId,
        status: "active",
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    await ctx.db.collection<InviteDoc>("invites").updateOne(
      { _id: invite._id, organizationId: invite.organizationId, acceptedAt: null },
      { $set: { acceptedAt: now } },
    );
    await syncSeats(ctx.db, invite.organizationId);
    const membership = await ctx.db.collection<MembershipDoc>("memberships").findOne({
      _id: membershipId,
      organizationId: invite.organizationId,
    });
    if (!membership) throw new HttpError(500, "Membership was not created", "INTERNAL");
    const name = await roleName(ctx.db, membership.roleId);
    await logAudit(ctx.db, {
      organizationId: invite.organizationId,
      actor: { userId: actor.userId.toHexString(), type: "user" },
      action: "invite.accept",
      resourceType: "membership",
      resourceId: membershipId.toHexString(),
      before: null,
      after: publicMembership(membership, name),
      metadata: requestMeta(request, ctx.requestId),
    });
    return json({ membership: publicMembership(membership, name) }, 201);
  });
}

export async function createInviteForNewAdmin(
  db: Db,
  input: { organizationId: ObjectId; email: string; roleId: ObjectId; createdBy: ObjectId; requestId: string },
): Promise<{ id: string; acceptPath: string }> {
  await assertSeatAvailable(db, input.organizationId, input.email);
  const created = await insertInvite(db, input);
  if (process.env.NODE_ENV !== "production") {
    const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
    logInfo({ msg: "invite_created", inviteUrl: `${base}${created.acceptPath}` });
  }
  await logAudit(db, {
    organizationId: input.organizationId,
    actor: { userId: input.createdBy.toHexString(), type: "user" },
    action: "invite.create",
    resourceType: "invite",
    resourceId: created.id,
    before: null,
    after: { email: input.email, acceptPath: created.acceptPath },
    metadata: { ip: "", userAgent: "", correlationId: input.requestId },
  });
  return { id: created.id, acceptPath: created.acceptPath };
}

async function insertInvite(
  db: Db,
  input: { organizationId: ObjectId; email: string; roleId: ObjectId; teamId?: ObjectId | null; createdBy: ObjectId },
): Promise<{ id: string; acceptPath: string; expiresAt: string; token: string }> {
  const now = new Date();
  const token = generateInviteToken();
  const doc: InviteDoc = {
    _id: new ObjectId(),
    organizationId: input.organizationId,
    email: input.email,
    roleId: input.roleId,
    teamId: input.teamId ?? null,
    token,
    expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
    acceptedAt: null,
    createdBy: input.createdBy,
    createdAt: now,
  };
  await db.collection<InviteDoc>("invites").insertOne(doc);
  const acceptPath = `/app/invites/accept?token=${token}`;
  return { id: doc._id.toHexString(), acceptPath, expiresAt: doc.expiresAt.toISOString(), token };
}

function isAssignable(role: string): role is RoleName {
  return (ASSIGNABLE_ROLES as readonly string[]).includes(role);
}
