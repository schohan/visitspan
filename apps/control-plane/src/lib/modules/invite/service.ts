import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { emailEnabled } from "@/lib/mail";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { checkUserRateLimit, consume } from "@/lib/middleware/rate-limit";
import { auditMutation, requireAuth, runTenant, withRequest, type TenantContext } from "@/lib/middleware/tenant";
import { generateInviteToken } from "@/lib/modules/apikey/keys";
import { assertSeatAvailable, syncSeats } from "@/lib/modules/billing/seats";
import { emailInvite, type EmailResult } from "@/lib/modules/invite/email";
import { assertCanJoinOrganization, grantableRole, grantableRoles } from "@/lib/modules/membership/service";
import {
  publicMembership,
  roleName,
  type InviteDoc,
  type MembershipDoc,
  type OrganizationDoc,
  type UserDoc,
} from "@/lib/types";
import { isRecord, readJson, requireEmail, requireObjectId } from "@/lib/validate";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESEND_WAIT_MS = 60_000;

export function createInvite(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.invite", async (tenant) => {
      const body = await readJson(request);
      if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
      const email = requireEmail(body.email);
      const role = typeof body.role === "string" ? body.role : "org_member";
      const teamId = body.teamId === undefined || body.teamId === null ? null : requireObjectId(String(body.teamId), "INVALID_TEAM_ID");
      if (teamId) {
        const team = await tenant.db.collection("teams").findOne({ _id: teamId, organizationId: tenant.orgId });
        if (!team) throw new HttpError(404, "Team not found", "TEAM_NOT_FOUND");
      }
      const roleId = await grantableRole(tenant, role, teamId);
      await assertSeatAvailable(tenant.db, tenant.orgId, email);
      const created = await insertInvite(tenant.db, {
        organizationId: tenant.orgId,
        email,
        roleId,
        teamId,
        createdBy: tenant.actor.userId,
      });
      await auditMutation(tenant, "invite.create", "invite", created.id, null, {
        email,
        role,
      });
      const emailed = await emailInvite({ organizationId: tenant.orgId, email }, tenant.org.name, created.acceptPath);
      return json({ invite: { id: created.id, email, role, expiresAt: created.expiresAt, acceptPath: created.acceptPath, emailed } }, 201);
    }),
  );
}

/** Pending invitations, and what this person can offer in a new one. */
export function listInvites(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.invite", async (tenant) =>
      json({ items: await pendingInvites(tenant.db, tenant.orgId), roles: await grantableRoles(tenant), canEmail: emailEnabled() })),
  );
}

/** Never the link: it is shown once, to the person who made the invitation. */
export async function pendingInvites(db: Db, organizationId: ObjectId) {
  const rows = await db.collection<InviteDoc>("invites")
    .find({ organizationId, acceptedAt: null, expiresAt: { $gt: new Date() } }).sort({ _id: 1 }).toArray();
  const [roles, teams] = await Promise.all([
    db.collection("roles").find({ _id: { $in: rows.map((row) => row.roleId) } }).toArray(),
    db.collection("teams").find({ organizationId, _id: { $in: rows.flatMap((row) => row.teamId ?? []) } }).toArray(),
  ]);
  return rows.map((row) => ({
    id: row._id.toHexString(),
    email: row.email,
    role: String(roles.find((role) => role._id.equals(row.roleId))?.name ?? "unknown"),
    team: row.teamId ? String(teams.find((team) => team._id.equals(row.teamId!))?.name ?? "Deleted team") : null,
    expiresAt: row.expiresAt.toISOString(),
  }));
}

/** Makes a new link for a pending invitation and starts its 7 days again. The old link stops working. */
export function replaceInvite(request: Request, orgId: string, inviteId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.manage", async (tenant) => {
      const token = generateInviteToken();
      const { invite, role, expiresAt } = await renewInvite(tenant, inviteId, { token });
      await auditMutation(tenant, "invite.replace_link", "invite", invite._id.toHexString(), null, { email: invite.email, role });
      return json({ invite: { id: invite._id.toHexString(), email: invite.email, role, expiresAt: expiresAt.toISOString(), acceptPath: acceptPath(token) } });
    }),
  );
}

/** Sends a pending invitation again with the same link, so an earlier copy works too, and starts its 7 days again. */
export function resendInvite(request: Request, orgId: string, inviteId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.manage", async (tenant) => {
      if (!emailEnabled()) throw new HttpError(409, "Email is off here. Use Replace link and send the link yourself.", "EMAIL_OFF");
      const { invite, role, expiresAt } = await renewInvite(tenant, inviteId, {});
      const id = invite._id.toHexString();
      if (!(await consume(`invite-resend:${id}`, 1, RESEND_WAIT_MS)).ok) {
        throw new HttpError(429, "This invitation was sent less than a minute ago. Wait before sending it again.", "RATE_LIMITED");
      }
      const emailed = await emailInvite(invite, tenant.org.name, acceptPath(invite.token));
      if (emailed === "limited") throw new HttpError(429, "Your organization has sent too many invitation emails today. Use Replace link and send the link yourself.", "RATE_LIMITED");
      if (emailed !== "sent") throw new HttpError(502, "The email could not be sent. Try again later, or use Replace link and send the link yourself.", "EMAIL_FAILED");
      await auditMutation(tenant, "invite.resend", "invite", id, null, { email: invite.email, role });
      return json({ invite: { id, email: invite.email, role, expiresAt: expiresAt.toISOString() } });
    }),
  );
}

/** Starts a pending invitation's 7 days again. Only for a role this person may give. */
async function renewInvite(tenant: TenantContext, inviteId: string, change: { token?: string }) {
  const pending = {
    _id: requireObjectId(inviteId, "INVALID_INVITE_ID"), organizationId: tenant.orgId, acceptedAt: null, expiresAt: { $gt: new Date() },
  };
  const invites = tenant.db.collection<InviteDoc>("invites");
  const found = await invites.findOne(pending);
  if (!found) throw new HttpError(404, "Invite not found", "INVITE_NOT_FOUND");
  const role = await roleName(tenant.db, found.roleId);
  await grantableRole(tenant, role, found.teamId);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  // The stored one, in case someone replaced the link meanwhile.
  const invite = await invites.findOneAndUpdate(pending, { $set: { ...change, expiresAt } }, { returnDocument: "after" });
  if (!invite) throw new HttpError(404, "Invite not found", "INVITE_NOT_FOUND");
  return { invite, role, expiresAt };
}

/** Cancels an invitation that nobody has accepted, which frees its seat and stops its link. */
export function revokeInvite(request: Request, orgId: string, inviteId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.manage", async (tenant) => {
      const invite = await tenant.db.collection<InviteDoc>("invites").findOneAndDelete({
        _id: requireObjectId(inviteId, "INVALID_INVITE_ID"),
        organizationId: tenant.orgId,
        acceptedAt: null,
      });
      if (!invite) throw new HttpError(404, "Invite not found", "INVITE_NOT_FOUND");
      const role = await roleName(tenant.db, invite.roleId);
      await auditMutation(tenant, "invite.revoke", "invite", invite._id.toHexString(), { email: invite.email, role }, null);
      return json({ ok: true });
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
  input: { organizationId: ObjectId; organization: string; email: string; roleId: ObjectId; createdBy: ObjectId; requestId: string },
): Promise<{ id: string; acceptPath: string; emailed: EmailResult }> {
  await assertSeatAvailable(db, input.organizationId, input.email);
  const created = await insertInvite(db, input);
  await logAudit(db, {
    organizationId: input.organizationId,
    actor: { userId: input.createdBy.toHexString(), type: "user" },
    action: "invite.create",
    resourceType: "invite",
    resourceId: created.id,
    before: null,
    after: { email: input.email },
    metadata: { ip: "", userAgent: "", correlationId: input.requestId },
  });
  return { id: created.id, acceptPath: created.acceptPath, emailed: await emailInvite(input, input.organization, created.acceptPath) };
}

const acceptPath = (token: string): string => `/app/invites/accept?token=${token}`;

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
  return { id: doc._id.toHexString(), acceptPath: acceptPath(token), expiresAt: doc.expiresAt.toISOString(), token };
}
