import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { auditMutation, runTenant, withRequest, type TenantContext } from "@/lib/middleware/tenant";
import { assertSeatAvailable, syncSeats } from "@/lib/modules/billing/seats";
import { activeMembershipClause, publicMembership, roleName, type MembershipDoc } from "@/lib/types";
import { pageArgs, readJson, requireObjectId } from "@/lib/validate";

const ACTIONS = ["deactivate", "reactivate", "delete", "restore"] as const;
type MembershipAction = (typeof ACTIONS)[number];

export function listMemberships(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "member.manage", async (tenant) => {
      const { limit, cursor } = pageArgs(new URL(request.url));
      const filter: Record<string, unknown> = { organizationId: tenant.orgId };
      if (cursor) filter._id = { $gt: cursor };
      const rows = await tenant.db
        .collection<MembershipDoc>("memberships")
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      const items = await Promise.all(rows.map(async (row) => publicMembership(row, await roleName(tenant.db, row.roleId))));
      return json({
        items,
        nextCursor: rows.length === limit ? rows[rows.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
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
      const next = await applyAction(tenant, current, action);
      await syncSeats(tenant.db, tenant.orgId);
      const name = await roleName(tenant.db, next.roleId);
      await auditMutation(
        tenant,
        `membership.${action}`,
        "membership",
        id.toHexString(),
        publicMembership(current, name),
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

async function applyAction(tenant: TenantContext, current: MembershipDoc, action: MembershipAction): Promise<MembershipDoc> {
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
  if (typeof body !== "object" || body === null || !("action" in body)) {
    throw new HttpError(400, "action is required", "VALIDATION_ERROR");
  }
  const action = (body as { action?: unknown }).action;
  if (action === "deactivate" || action === "reactivate" || action === "delete" || action === "restore") return action;
  throw new HttpError(400, "Unknown membership action", "VALIDATION_ERROR");
}
