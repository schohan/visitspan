import type { Db, Filter } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { assumedRole, requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { billingFor, countActiveSeats, isPlan } from "@/lib/modules/billing/seats";
import { tierLimits } from "@/lib/modules/rbac/seed";
import {
  iso,
  publicOrganization,
  type AuditDoc,
  type BillingDoc,
  type InviteDoc,
  type MembershipDoc,
  type OrganizationDoc,
  type PlanName,
  type TeamDoc,
  type UserDoc,
} from "@/lib/types";
import { isRecord, pageArgs, readJson, requireName, requireObjectId, searchPattern } from "@/lib/validate";

// Platform routes: the only ones that read across organizations. Each starts with requireSuperadmin.

const STATUSES = ["active", "suspended", "deactivated"] as const;
const MAX_MEMBERS = 1000;
const RECENT_ACTIVITY = 20;

export function listTenants(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const url = new URL(request.url);
    const { limit, cursor } = pageArgs(url);
    const filter: Filter<OrganizationDoc> = {};
    if (cursor) filter._id = { $gt: cursor };
    const pattern = searchPattern(url.searchParams.get("q"));
    if (pattern) filter.$or = [{ name: pattern }, { slug: pattern }];
    const status = STATUSES.find((item) => item === url.searchParams.get("status"));
    if (status) filter.status = status;

    const orgs = await ctx.db.collection<OrganizationDoc>("organizations").find(filter).sort({ _id: 1 }).limit(limit).toArray();
    const accounts = await ctx.db.collection<BillingDoc>("billingAccounts")
      .find({ organizationId: { $in: orgs.map((org) => org._id) } }).toArray();
    return json({
      items: orgs.map((org) => {
        const account = accounts.find((item) => item.organizationId.equals(org._id));
        return { ...publicOrganization(org), seats: account?.usage.currentSeats ?? 0, maxSeats: account?.limits.maxSeats ?? 0 };
      }),
      nextCursor: orgs.length === limit ? orgs[orgs.length - 1]?._id.toHexString() ?? null : null,
    });
  });
}

export function getTenant(request: Request, orgIdParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const org = await findTenant(ctx.db, orgIdParam);
    const own = { organizationId: org._id };
    const [billing, seats, teams, memberships, invites, activity] = await Promise.all([
      billingFor(ctx.db, org._id),
      countActiveSeats(ctx.db, org._id),
      ctx.db.collection<TeamDoc>("teams").find(own).toArray(),
      ctx.db.collection<MembershipDoc>("memberships").find({ ...own, status: { $ne: "deleted" } }).sort({ _id: 1 }).limit(MAX_MEMBERS).toArray(),
      ctx.db.collection<InviteDoc>("invites").find({ ...own, acceptedAt: null, expiresAt: { $gt: new Date() } }).sort({ _id: 1 }).toArray(),
      ctx.db.collection<AuditDoc>("auditLogs").find(own).sort({ timestamp: -1 }).limit(RECENT_ACTIVITY).toArray(),
    ]);
    const people = [...memberships.map((item) => item.userId), ...activity.flatMap((item) => ObjectId.isValid(item.actor.userId) ? new ObjectId(item.actor.userId) : [])];
    const [users, roles] = await Promise.all([
      ctx.db.collection<UserDoc>("users").find({ _id: { $in: people } }).toArray(),
      ctx.db.collection("roles").find({ _id: { $in: [...memberships, ...invites].map((item) => item.roleId) } }).toArray(),
    ]);
    const user = new Map(users.map((item) => [item._id.toHexString(), item]));
    const role = new Map(roles.map((item) => [item._id.toHexString(), String(item.name)]));
    const team = new Map(teams.map((item) => [item._id.toHexString(), item.name]));

    const acting = actor.type === "user" ? await assumedRole(ctx.db, actor) : null;
    return json({
      organization: publicOrganization(org),
      // Member changes use the tenant routes, which hold an assumed role to its own permissions.
      assumedRole: acting?.organizationId.equals(org._id) ? acting.role : null,
      billing: { limits: billing.limits, seats, teams: teams.length, managedByStripe: planIsManaged(billing) },
      members: memberships.map((item) => {
        const person = user.get(item.userId.toHexString());
        return {
          id: item._id.toHexString(),
          name: person?.name ?? "",
          email: person?.email ?? "",
          role: role.get(item.roleId.toHexString()) ?? "unknown",
          team: item.teamId ? team.get(item.teamId.toHexString()) ?? "Deleted team" : null,
          status: item.status,
          suspended: Boolean(person?.suspendedAt),
        };
      }),
      // Never the token: it is shown once, to the person who made the invitation.
      invites: invites.map((item) => ({
        id: item._id.toHexString(),
        email: item.email,
        role: role.get(item.roleId.toHexString()) ?? "unknown",
        expiresAt: iso(item.expiresAt),
      })),
      activity: activity.map((item) => ({
        at: iso(item.timestamp),
        action: item.action,
        by: item.actor.type === "system" ? "System" : user.get(item.actor.userId)?.email ?? "Unknown",
        assumedRole: item.actor.assumedRole ?? null,
      })),
    });
  });
}

export function updateTenant(request: Request, orgIdParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const org = await findTenant(ctx.db, orgIdParam);
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");

    // Validate everything first, so a bad field never leaves half a change.
    const next: Partial<Pick<OrganizationDoc, "name" | "plan" | "status">> = {};
    if (body.name !== undefined) next.name = requireName(body.name);
    if (body.plan !== undefined) {
      if (typeof body.plan !== "string" || !isPlan(body.plan)) throw new HttpError(400, "Unknown plan", "VALIDATION_ERROR");
      next.plan = body.plan;
    }
    if (body.status !== undefined) {
      next.status = STATUSES.find((item) => item === body.status);
      if (!next.status) throw new HttpError(400, "status must be active, suspended, or deactivated", "VALIDATION_ERROR");
    }
    if (Object.keys(next).length === 0) throw new HttpError(400, "No changes", "VALIDATION_ERROR");

    if (next.plan && next.plan !== org.plan) await setPlan(ctx.db, org._id, next.plan);
    const updatedAt = new Date();
    await ctx.db.collection<OrganizationDoc>("organizations").updateOne(
      { _id: org._id, organizationId: org._id },
      { $set: { ...next, updatedAt } },
    );
    for (const [field, action] of [["name", "org.update"], ["plan", "org.plan"], ["status", "org.status"]] as const) {
      if (next[field] === undefined || next[field] === org[field]) continue;
      await logAudit(ctx.db, {
        organizationId: org._id,
        actor: { userId: actor.userId.toHexString(), type: "user" },
        action,
        resourceType: "organization",
        resourceId: org._id.toHexString(),
        before: { [field]: org[field] },
        after: { [field]: next[field] },
        metadata: requestMeta(ctx.request, ctx.requestId),
      });
    }
    return json({ organization: publicOrganization({ ...org, ...next, updatedAt }) });
  });
}

/** The plan decides the enforced limits. A paid subscription sets both itself, so leave it alone. */
async function setPlan(db: Db, orgId: ObjectId, plan: PlanName): Promise<void> {
  const account = await billingFor(db, orgId);
  const limits = await tierLimits(db, plan);
  const changed = planIsManaged(account) ? null : await db.collection<BillingDoc>("billingAccounts").updateOne(
    { _id: account._id, organizationId: orgId, stripeSubscriptionId: null },
    { $set: { plan, limits, updatedAt: new Date() } },
  );
  if (!changed?.matchedCount) {
    throw new HttpError(409, "This plan follows a Stripe subscription or checkout. Change it there.", "PLAN_MANAGED");
  }
}

function planIsManaged(account: BillingDoc & { pending?: { until: Date } }): boolean {
  return Boolean(account.stripeSubscriptionId) || Boolean(account.pending && account.pending.until > new Date());
}

async function findTenant(db: Db, orgIdParam: string): Promise<OrganizationDoc> {
  const orgId = requireObjectId(orgIdParam);
  const org = await db.collection<OrganizationDoc>("organizations").findOne({ _id: orgId, organizationId: orgId });
  if (!org) throw new HttpError(404, "Organization not found", "ORG_NOT_FOUND");
  return org;
}
