import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { requireSuperadmin, withRequest, type RequestContext } from "@/lib/middleware/tenant";
import { ASSIGNABLE_ROLES, type AssumedRoleDoc, type OrganizationDoc } from "@/lib/types";
import { isRecord, readJson, requireObjectId } from "@/lib/validate";

const HOUR_MS = 60 * 60_000;

const assumed = (ctx: RequestContext) => ctx.db.collection<AssumedRoleDoc>("assumedRoles");

/** Lets this sign-in act with one role in one organization, for an hour. Starting again replaces the last one. */
export function assumeRole(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const { userId, sessionId } = await signedInSuperadmin(ctx);
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
    const role = ASSIGNABLE_ROLES.find((item) => item === body.role);
    if (!role) throw new HttpError(400, "Unknown role", "ROLE_NOT_FOUND");
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 3 || reason.length > 200) throw new HttpError(400, "Enter a reason, up to 200 characters", "VALIDATION_ERROR");
    const organizationId = requireObjectId(String(body.organizationId), "INVALID_ORG_ID");
    const org = await ctx.db.collection<OrganizationDoc>("organizations").findOne({ _id: organizationId, organizationId });
    if (!org) throw new HttpError(404, "Organization not found", "ORG_NOT_FOUND");
    if (org.status !== "active") throw new HttpError(409, "Activate this organization first", "ORG_UNAVAILABLE");

    const startedAt = new Date();
    const next = { userId, organizationId, role, startedAt, expiresAt: new Date(startedAt.getTime() + HOUR_MS) };
    // Recorded first, so there is never a visit without a record.
    await record(ctx, "role.assume", next, { reason, until: next.expiresAt });
    const before = await assumed(ctx).findOneAndReplace({ _id: sessionId }, next, { upsert: true, returnDocument: "before" });
    if (before && before.expiresAt > startedAt) await record(ctx, "role.exit", before, null);
    return json({ organizationId: organizationId.toHexString(), role, expiresAt: next.expiresAt.toISOString() });
  });
}

export function exitRole(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const { sessionId } = await signedInSuperadmin(ctx);
    const before = await assumed(ctx).findOneAndDelete({ _id: sessionId });
    // One that ran out already says so: its first record has the end time.
    if (before && before.expiresAt > new Date()) await record(ctx, "role.exit", before, null);
    return new Response(null, { status: 204 });
  });
}

async function signedInSuperadmin(ctx: RequestContext): Promise<{ userId: ObjectId; sessionId: string }> {
  const actor = await requireSuperadmin(ctx);
  if (actor.type !== "user" || !actor.sessionId) throw new HttpError(403, "Sign in to assume a role", "INSUFFICIENT_PERMISSION");
  return { userId: actor.userId, sessionId: actor.sessionId };
}

function record(ctx: RequestContext, action: "role.assume" | "role.exit", visit: Omit<AssumedRoleDoc, "_id">, after: unknown): Promise<void> {
  return logAudit(ctx.db, {
    organizationId: visit.organizationId,
    actor: { userId: visit.userId.toHexString(), type: "user", assumedRole: visit.role },
    action,
    resourceType: "organization",
    resourceId: visit.organizationId.toHexString(),
    before: null,
    after,
    metadata: requestMeta(ctx.request, ctx.requestId),
  });
}
