import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { json } from "@/lib/errors";
import { rethrowDuplicate } from "@/lib/errors";
import { auditMutation, runTenant, withRequest } from "@/lib/middleware/tenant";
import { publicTeam, type MembershipDoc, type TeamDoc } from "@/lib/types";
import { pageArgs, readJson, requireName, requireObjectId, slugify } from "@/lib/validate";
import { HttpError } from "@/lib/errors";
import { billingFor } from "@/lib/modules/billing/seats";
import { TeamRepository } from "@/lib/modules/team/repository";

export function listTeams(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "team.view", async (tenant) => {
      const { limit, cursor } = pageArgs(new URL(request.url));
      const teams = await new TeamRepository(tenant.db, tenant.orgId).list(limit, cursor);
      const nextCursor = teams.length === limit ? teams[teams.length - 1]?._id.toHexString() ?? null : null;
      return json({ items: teams.map(publicTeam), nextCursor });
    }),
  );
}

export function createTeam(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "team.create", async (tenant) => {
      const body = await readJson(request);
      const name = requireName(isName(body) ? body.name : undefined);
      const slug = slugify(name);
      if (!slug) throw new HttpError(400, "name cannot become a slug", "VALIDATION_ERROR");
      const repo = new TeamRepository(tenant.db, tenant.orgId);
      const billing = await billingFor(tenant.db, tenant.orgId);
      const count = await tenant.db.collection("teams").countDocuments({ organizationId: tenant.orgId });
      if (count >= billing.limits.maxTeams) throw new HttpError(403, "Team limit reached", "TEAM_LIMIT");
      const now = new Date();
      const team: TeamDoc = {
        _id: new ObjectId(),
        organizationId: tenant.orgId,
        name,
        slug,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await repo.insert(team);
      } catch (error) {
        rethrowDuplicate(error, "Team name already exists", "NAME_TAKEN");
      }
      await ensureTeamAdmin(tenant.db, tenant.orgId, tenant.actor.userId, team._id);
      await auditMutation(tenant, "team.create", "team", team._id.toHexString(), null, publicTeam(team));
      return json({ team: publicTeam(team) }, 201);
    }),
  );
}

export function updateTeam(request: Request, orgId: string, teamId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "team.update", async (tenant) => {
      const id = requireObjectId(teamId, "INVALID_TEAM_ID");
      const body = await readJson(request);
      const name = requireName(isName(body) ? body.name : undefined);
      const slug = slugify(name);
      if (!slug) throw new HttpError(400, "name cannot become a slug", "VALIDATION_ERROR");
      const repo = new TeamRepository(tenant.db, tenant.orgId);
      const before = await repo.findById(id);
      if (!before) throw new HttpError(404, "Team not found", "TEAM_NOT_FOUND");
      let after: TeamDoc | null;
      try {
        after = await repo.updateName(id, name, slug, new Date());
      } catch (error) {
        rethrowDuplicate(error, "Team name already exists", "NAME_TAKEN");
      }
      if (!after) throw new HttpError(404, "Team not found", "TEAM_NOT_FOUND");
      await auditMutation(tenant, "team.update", "team", id.toHexString(), publicTeam(before), publicTeam(after));
      return json({ team: publicTeam(after) });
    }),
  );
}

async function ensureTeamAdmin(db: Db, orgId: ObjectId, userId: ObjectId, teamId: ObjectId) {
  const role = await db.collection("roles").findOne({ name: "team_admin" });
  if (!role) throw new HttpError(500, "team_admin role is missing", "ROLE_NOT_FOUND");
  const now = new Date();
  const existing = await db.collection<MembershipDoc>("memberships").findOne({
    userId,
    organizationId: orgId,
    teamId,
  });
  if (existing) {
    await db.collection<MembershipDoc>("memberships").updateOne(
      { _id: existing._id, organizationId: orgId },
      { $set: { roleId: role._id, status: "active", deletedAt: null, updatedAt: now } },
    );
    return;
  }
  await db.collection<MembershipDoc>("memberships").insertOne({
    _id: new ObjectId(),
    userId,
    organizationId: orgId,
    teamId,
    roleId: role._id,
    status: "active",
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  });
}

function isName(value: unknown): value is { name?: unknown } {
  return typeof value === "object" && value !== null;
}
