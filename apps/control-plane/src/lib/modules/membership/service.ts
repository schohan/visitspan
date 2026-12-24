import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { auditMutation, rolePermissions, runTenant, withRequest, type TenantContext } from "@/lib/middleware/tenant";
import { assertSeatAvailable, syncSeats } from "@/lib/modules/billing/seats";
import { ASSIGNABLE_ROLES, activeMembershipClause, publicMembership, roleName, type MembershipDoc, type RoleName, type TeamDoc, type UserDoc } from "@/lib/types";
import { isRecord, pageArgs, readJson, requireObjectId } from "@/lib/validate";

const ACTIONS = ["deactivate", "reactivate", "delete", "restore", "role"] as const;
type MembershipAction = (typeof ACTIONS)[number];

export function listMemberships(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.manage", async (tenant) => {
      const { limit, cursor } = pageArgs(new URL(request.url));
      const rows = await tenant.db
        .collection<MembershipDoc>("memberships")
        .find({ organizationId: tenant.orgId, status: { $ne: "deleted" }, ...(cursor ? { _id: { $gt: cursor } } : {}) })
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: await describeMembers(tenant.db, tenant.orgId, rows),
        nextCursor: rows.length === limit ? rows[rows.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

/** Memberships of one organization, with the names to show for each. */
export async function describeMembers(db: Db, organizationId: ObjectId, rows: MembershipDoc[]) {
  const [users, roles, teams] = await Promise.all([
    db.collection<UserDoc>("users").find({ _id: { $in: rows.map((row) => row.userId) } }).toArray(),
    db.collection("roles").find({ _id: { $in: rows.map((row) => row.roleId) } }).toArray(),
    db.collection<TeamDoc>("teams").find({ organizationId, _id: { $in: rows.flatMap((row) => row.teamId ?? []) } }).toArray(),
  ]);
  return rows.map((row) => {
    const person = users.find((user) => user._id.equals(row.userId));
    return {
      id: row._id.toHexString(),
      userId: row.userId.toHexString(),
      name: person?.name ?? "",
      email: person?.email ?? "",
      role: String(roles.find((role) => role._id.equals(row.roleId))?.name ?? "unknown"),
      team: row.teamId ? teams.find((team) => team._id.equals(row.teamId!))?.name ?? "Deleted team" : null,
      status: row.status,
      suspended: Boolean(person?.suspendedAt),
    };
  });
}

export function changeMembership(request: Request, orgId: string, membershipId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.manage", async (tenant) => {
      const id = requireObjectId(membershipId, "INVALID_MEMBERSHIP_ID");
      const body = await readJson(request);
      const action = membershipAction(body);
      const current = await tenant.db.collection<MembershipDoc>("memberships").findOne({
        _id: id,
        organizationId: tenant.orgId,
      });
      if (!current) throw new HttpError(404, "Membership not found", "MEMBERSHIP_NOT_FOUND");
      const next = action === "role"
        ? await changeRole(tenant, current, isRecord(body) ? body.role : undefined)
        : await applyAction(tenant, current, action);
      await syncSeats(tenant.db, tenant.orgId);
      const name = await roleName(tenant.db, next.roleId);
      await auditMutation(
        tenant,
        `membership.${action}`,
        "membership",
        id.toHexString(),
        publicMembership(current, await roleName(tenant.db, current.roleId)),
        publicMembership(next, name),
      );
      return json({ membership: publicMembership(next, name) });
    }),
  );
}

export async function assertCanJoinOrganization(db: Db, userId: ObjectId, nextOrgId?: ObjectId): Promise<void> {
  const existing = await db.collection("memberships").findOne({
    userId,
    organizationId: nextOrgId ? { $type: "objectId", $ne: nextOrgId } : { $type: "objectId" },
    status: { $ne: "deleted" },
    deletedAt: { $not: { $type: "date" } },
  });
  if (existing) throw new HttpError(409, "A user can belong to only one organization", "ONE_ORG_ONLY");
}

async function applyAction(tenant: TenantContext, current: MembershipDoc, action: Exclude<MembershipAction, "role">): Promise<MembershipDoc> {
  if (action === "deactivate" || action === "delete") {
    await assertNotLastAdmin(tenant, current);
  }
  if (action === "reactivate" && current.status !== "deactivated") {
    throw new HttpError(409, "Only a deactivated membership can be reactivated", "INVALID_MEMBERSHIP_STATE");
  }
  if (action === "restore" && current.status !== "deleted") {
    throw new HttpError(409, "Only a removed membership can be restored", "INVALID_MEMBERSHIP_STATE");
  }
  if ((action === "deactivate" || action === "delete") && (current.status === "deleted" || current.deletedAt)) {
    throw new HttpError(409, "Membership is already removed", "INVALID_MEMBERSHIP_STATE");
  }
  if (action === "reactivate" || action === "restore") {
    await assertCanJoinOrganization(tenant.db, current.userId, tenant.orgId);
    const user = await tenant.db.collection("users").findOne({ _id: current.userId });
    if (user && typeof user.email === "string") await assertSeatAvailable(tenant.db, tenant.orgId, user.email);
  }

  const now = new Date();
  const status = action === "deactivate" ? "deactivated" : action === "delete" ? "deleted" : "active";
  const deletedAt = action === "delete" ? now : null;
  await tenant.db.collection<MembershipDoc>("memberships").updateOne(
    { _id: current._id, organizationId: tenant.orgId },
    { $set: { status, deletedAt, updatedAt: now } },
  );
  return { ...current, status, deletedAt, updatedAt: now };
}

async function changeRole(tenant: TenantContext, current: MembershipDoc, role: unknown): Promise<MembershipDoc> {
  if (current.status !== "active" || current.deletedAt) {
    throw new HttpError(409, "Reactivate this member before changing their role", "INVALID_MEMBERSHIP_STATE");
  }
  const roleId = await grantableRole(tenant, role, current.teamId);
  if (roleId.equals(current.roleId)) return current;
  await assertNotLastAdmin(tenant, current);
  const updatedAt = new Date();
  await tenant.db.collection<MembershipDoc>("memberships").updateOne(
    { _id: current._id, organizationId: tenant.orgId },
    { $set: { roleId, updatedAt } },
  );
  return { ...current, roleId, updatedAt };
}

/** The id of a role this person may give to someone else. */
export async function grantableRole(tenant: TenantContext, role: unknown, teamId: ObjectId | null): Promise<ObjectId> {
  const name = ASSIGNABLE_ROLES.find((item) => item === role);
  if (!name) throw new HttpError(400, "Unknown role", "ROLE_NOT_FOUND");
  if ((name === "team_admin" || name === "team_member") && !teamId) {
    throw new HttpError(400, "teamId is required for a team role", "VALIDATION_ERROR");
  }
  const doc = await tenant.db.collection("roles").findOne({ name });
  if (!doc) throw new HttpError(400, "Unknown role", "ROLE_NOT_FOUND");
  if (!(await mayGrant(tenant, doc._id))) {
    throw new HttpError(403, "You can only give people roles you could hold yourself", "ROLE_NOT_GRANTABLE");
  }
  return doc._id;
}

/** The roles to offer this person when they invite someone. */
export async function grantableRoles(tenant: TenantContext): Promise<RoleName[]> {
  const docs = await tenant.db.collection("roles").find({ name: { $in: [...ASSIGNABLE_ROLES] } }).toArray();
  const allowed = await Promise.all(docs.map((doc) => mayGrant(tenant, doc._id)));
  return ASSIGNABLE_ROLES.filter((name) => docs.some((doc, index) => doc.name === name && allowed[index]));
}

async function mayGrant(tenant: TenantContext, roleId: ObjectId): Promise<boolean> {
  // A superadmin holds every permission, though on the platform pages they use only a few.
  if (tenant.platform) return true;
  return [...await rolePermissions(tenant.db, [roleId])].every((permission) => tenant.permissions.has(permission));
}

async function assertNotLastAdmin(tenant: TenantContext, current: MembershipDoc): Promise<void> {
  const role = await tenant.db.collection("roles").findOne({ _id: current.roleId });
  if (role?.name !== "org_admin" || current.teamId) return;
  const admins = await tenant.db.collection("memberships").countDocuments({
    organizationId: tenant.orgId,
    roleId: current.roleId,
    teamId: null,
    ...activeMembershipClause(),
  });
  if (admins <= 1) throw new HttpError(409, "The last organization admin cannot be removed", "LAST_ORG_ADMIN");
}

function membershipAction(body: unknown): MembershipAction {
  const action = isRecord(body) ? body.action : undefined;
  if (action === undefined) throw new HttpError(400, "action is required", "VALIDATION_ERROR");
  const known = ACTIONS.find((item) => item === action);
  if (!known) throw new HttpError(400, "Unknown membership action", "VALIDATION_ERROR");
  return known;
}
