import { ObjectId } from "mongodb";
import { HttpError, json, rethrowDuplicate } from "@/lib/errors";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { checkUserRateLimit } from "@/lib/middleware/rate-limit";
import { isSuperadmin, requireAuth, runTenant, withRequest } from "@/lib/middleware/tenant";
import { isPlan, syncSeats } from "@/lib/modules/billing/seats";
import { createInviteForNewAdmin } from "@/lib/modules/invite/service";
import { assertCanJoinOrganization } from "@/lib/modules/membership/service";
import { tierLimits } from "@/lib/modules/rbac/seed";
import {
  publicMembership,
  publicOrganization,
  publicTeam,
  type BillingDoc,
  type MembershipDoc,
  type OrganizationDoc,
  type PlanName,
  type TeamDoc,
  type UserDoc,
} from "@/lib/types";
import { applyOrganizationSettings } from "@/lib/modules/premises/settings";
import { isRecord, pageArgs, readJson, requireName, requireSlug } from "@/lib/validate";

export function createOrganization(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    const limited = await checkUserRateLimit(actor.userId);
    if (!limited.ok) throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
    const name = requireName(body.name);
    const slug = requireSlug(body.slug);
    const superadmin = await isSuperadmin(ctx.db, actor.userId);
    let plan: PlanName = "free";
    if (body.plan !== undefined) {
      if (!superadmin) throw new HttpError(403, "Only a superadmin can choose a plan", "INSUFFICIENT_PERMISSION");
      if (typeof body.plan !== "string" || !isPlan(body.plan)) {
        throw new HttpError(400, "Unknown plan", "VALIDATION_ERROR");
      }
      plan = body.plan;
    }
    const adminEmail = typeof body.adminEmail === "string" ? body.adminEmail.trim().toLowerCase() : actor.email;
    if (adminEmail !== actor.email && !superadmin) {
      throw new HttpError(403, "Only a superadmin can assign another admin", "INSUFFICIENT_PERMISSION");
    }

    const existingSlug = await ctx.db.collection("organizations").findOne({ slug });
    if (existingSlug) throw new HttpError(409, "Slug already exists", "SLUG_TAKEN");

    const adminUser = await ctx.db.collection<UserDoc>("users").findOne({ email: adminEmail, deletedAt: null });
    if (adminUser) await assertCanJoinOrganization(ctx.db, adminUser._id);
    else if (adminEmail === actor.email) await assertCanJoinOrganization(ctx.db, actor.userId);

    const now = new Date();
    const orgId = new ObjectId();
    const ownerId = adminUser?._id ?? actor.userId;
    const org: OrganizationDoc = {
      _id: orgId,
      organizationId: orgId,
      name,
      slug,
      ownerId,
      plan,
      settings: { region: "", timezone: "UTC" },
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
    const limits = await tierLimits(ctx.db, plan);
    const billing: BillingDoc = {
      _id: new ObjectId(),
      organizationId: orgId,
      plan,
      limits,
      usage: { currentSeats: adminUser || adminEmail === actor.email ? 1 : 0 },
      status: "active",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      createdAt: now,
      updatedAt: now,
    };
    const team: TeamDoc = {
      _id: new ObjectId(),
      organizationId: orgId,
      name: "General",
      slug: "general",
      createdAt: now,
      updatedAt: now,
    };
    try {
      await ctx.db.collection<OrganizationDoc>("organizations").insertOne(org);
      await ctx.db.collection<BillingDoc>("billingAccounts").insertOne(billing);
      await ctx.db.collection<TeamDoc>("teams").insertOne(team);
    } catch (error) {
      rethrowDuplicate(error, "Slug already exists", "SLUG_TAKEN");
    }

    let membership: MembershipDoc | null = null;
    let invite: { id: string; acceptPath: string } | null = null;
    const orgAdmin = await ctx.db.collection("roles").findOne({ name: "org_admin" });
    if (!orgAdmin) throw new HttpError(500, "org_admin role is missing", "ROLE_NOT_FOUND");
    if (adminUser) {
      membership = {
        _id: new ObjectId(),
        userId: adminUser._id,
        organizationId: orgId,
        teamId: null,
        roleId: orgAdmin._id,
        status: "active",
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await ctx.db.collection<MembershipDoc>("memberships").insertOne(membership);
      await syncSeats(ctx.db, orgId);
    } else {
      invite = await createInviteForNewAdmin(ctx.db, {
        organizationId: orgId,
        email: adminEmail,
        roleId: orgAdmin._id,
        createdBy: actor.userId,
        requestId: ctx.requestId,
      });
    }

    await logAudit(ctx.db, {
      organizationId: orgId,
      actor: { userId: actor.userId.toHexString(), type: actor.type },
      action: "org.create",
      resourceType: "organization",
      resourceId: orgId.toHexString(),
      before: null,
      after: publicOrganization(org),
      metadata: requestMeta(ctx.request, ctx.requestId),
    });
    return json(
      {
        organization: publicOrganization(org),
        team: publicTeam(team),
        billing: { plan: billing.plan, limits: billing.limits, usage: billing.usage },
        membership: membership ? publicMembership(membership, "org_admin") : null,
        invite,
      },
      201,
    );
  });
}

export function getAccess(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "org.view", async (tenant) => {
      return json({
        organization: publicOrganization(tenant.org),
        permissions: [...tenant.permissions].sort(),
      });
    }),
  );
}

export function listOrganizations(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    if (!(await isSuperadmin(ctx.db, actor.userId))) {
      throw new HttpError(403, "Superadmin required", "INSUFFICIENT_PERMISSION");
    }
    const limited = await checkUserRateLimit(actor.userId);
    if (!limited.ok) throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
    const { limit, cursor } = pageArgs(new URL(request.url));
    const filter: Record<string, unknown> = {};
    if (cursor) filter._id = { $gt: cursor };
    const orgs = await ctx.db.collection<OrganizationDoc>("organizations").find(filter).sort({ _id: 1 }).limit(limit).toArray();
    return json({
      items: orgs.map(publicOrganization),
      nextCursor: orgs.length === limit ? orgs[orgs.length - 1]?._id.toHexString() ?? null : null,
    });
  });
}

export function updateOrganizationStatus(request: Request, orgIdParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    if (!(await isSuperadmin(ctx.db, actor.userId))) {
      throw new HttpError(403, "Superadmin required", "INSUFFICIENT_PERMISSION");
    }
    const orgId = requireOrgId(orgIdParam);
    const org = await ctx.db.collection<OrganizationDoc>("organizations").findOne({ _id: orgId, organizationId: orgId });
    if (!org) throw new HttpError(404, "Organization not found", "ORG_NOT_FOUND");
    const body = await readJson(request);
    if (!isRecord(body) || (body.status !== "active" && body.status !== "suspended" && body.status !== "deactivated")) {
      throw new HttpError(400, "status must be active, suspended, or deactivated", "VALIDATION_ERROR");
    }
    const updatedAt = new Date();
    await ctx.db.collection<OrganizationDoc>("organizations").updateOne(
      { _id: orgId, organizationId: orgId },
      { $set: { status: body.status, updatedAt } },
    );
    await logAudit(ctx.db, {
      organizationId: orgId,
      actor: { userId: actor.userId.toHexString(), type: actor.type },
      action: "org.status",
      resourceType: "organization",
      resourceId: orgId.toHexString(),
      before: { status: org.status },
      after: { status: body.status },
      metadata: requestMeta(ctx.request, ctx.requestId),
    });
    return json({ organization: publicOrganization({ ...org, status: body.status, updatedAt }) });
  });
}

export function currentProfile(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    const user = await ctx.db.collection<UserDoc>("users").findOne({ _id: actor.userId });
    const membership = await ctx.db.collection<MembershipDoc>("memberships").findOne({
      userId: actor.userId,
      teamId: null,
      organizationId: { $type: "objectId" },
      status: { $ne: "deleted" },
    });
    const orgId = membership?.organizationId ?? null;
    const organization = orgId
      ? await ctx.db.collection<OrganizationDoc>("organizations").findOne({ _id: orgId, organizationId: orgId })
      : null;
    return json({
      user: { id: actor.userId.toHexString(), email: actor.email, name: user?.name ?? "" },
      organization: organization ? publicOrganization(organization) : null,
      membershipStatus: membership?.status ?? null,
      superadmin: await isSuperadmin(ctx.db, actor.userId),
    });
  });
}

export function updateOrganization(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "org.manage", async (tenant) => {
      const body = await readJson(request);
      if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
      const sets: Record<string, unknown> = {};
      let name = tenant.org.name;
      if (body.name !== undefined) {
        name = requireName(body.name);
        sets.name = name;
      }
      let settings = tenant.org.settings;
      if (body.settings !== undefined) {
        settings = applyOrganizationSettings(tenant.org.settings, body.settings);
        sets.settings = settings;
      }
      if (Object.keys(sets).length === 0) throw new HttpError(400, "No changes", "VALIDATION_ERROR");
      const updatedAt = new Date();
      sets.updatedAt = updatedAt;
      await tenant.db.collection<OrganizationDoc>("organizations").updateOne(
        { _id: tenant.orgId, organizationId: tenant.orgId },
        { $set: sets },
      );
      const after = { ...tenant.org, name, settings, updatedAt };
      await logAudit(ctx.db, {
        organizationId: tenant.orgId,
        actor: { userId: tenant.actor.userId.toHexString(), type: tenant.actor.type === "apikey" ? "apikey" : "user" },
        action: "org.update",
        resourceType: "organization",
        resourceId: tenant.orgId.toHexString(),
        before: publicOrganization(tenant.org),
        after: publicOrganization(after),
        metadata: requestMeta(ctx.request, ctx.requestId),
      });
      return json({ organization: publicOrganization(after) });
    }),
  );
}

function requireOrgId(value: string): ObjectId {
  if (!/^[a-f0-9]{24}$/i.test(value)) throw new HttpError(400, "Invalid organization id", "INVALID_ORG_ID");
  return new ObjectId(value);
}
