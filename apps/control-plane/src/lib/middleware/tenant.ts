import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { getAuth } from "@/lib/auth";
import { HttpError, jsonError, safeErrorMessage } from "@/lib/errors";
import { logError, logInfo } from "@/lib/log";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { checkRateLimit, checkUserRateLimit } from "@/lib/middleware/rate-limit";
import { hashApiKey } from "@/lib/modules/apikey/keys";
import { PERMISSIONS, activeMembershipClause, activeUserClause, type OrganizationDoc, type UserDoc } from "@/lib/types";
import { parseObjectId } from "@/lib/validate";

export type Actor =
  | { type: "user"; userId: ObjectId; email: string; permissionsHint?: undefined }
  | { type: "apikey"; userId: ObjectId; email: string; apiKeyId: ObjectId; grants: string[] };

export type RequestContext = {
  request: Request;
  requestId: string;
  db: Db;
};

export type TenantContext = RequestContext & {
  actor: Actor;
  orgId: ObjectId;
  org: OrganizationDoc;
  permissions: Set<string>;
};

export async function withRequest(
  request: Request,
  run: (ctx: RequestContext) => Promise<Response>,
): Promise<Response> {
  const headerId = request.headers.get("x-request-id")?.trim();
  const requestId = headerId && headerId.length <= 200 ? headerId : crypto.randomUUID();
  const started = Date.now();
  let response: Response;
  try {
    const { getMongoDb } = await import("@/lib/db-config");
    const db = await getMongoDb();
    response = await run({ request, requestId, db });
  } catch (error) {
    if (error instanceof HttpError) {
      response = jsonError(error.status, error.message, error.code);
    } else {
      logError({ requestId, msg: safeErrorMessage(error) });
      response = jsonError(500, "Unexpected error", "INTERNAL");
    }
  }
  const headers = new Headers(response.headers);
  headers.set("x-request-id", requestId);
  logInfo({
    requestId,
    method: request.method,
    path: new URL(request.url).pathname,
    status: response.status,
    ms: Date.now() - started,
  });
  return new Response(response.body, { status: response.status, headers });
}

export async function requireAuth(ctx: RequestContext): Promise<Actor> {
  const header = ctx.request.headers.get("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) {
    return authenticateApiKey(ctx.db, header.slice(7).trim());
  }
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers: ctx.request.headers });
  if (!session?.user) throw new HttpError(401, "Sign in required", "UNAUTHORIZED");
  const user = await ctx.db.collection<UserDoc>("users").findOne({
    $or: [{ authUserId: session.user.id }, { email: session.user.email.toLowerCase() }],
    ...activeUserClause(),
  });
  if (!user) throw new HttpError(401, "Sign in required", "UNAUTHORIZED");
  return { type: "user", userId: user._id, email: user.email };
}

async function authenticateApiKey(db: Db, raw: string): Promise<Actor> {
  if (!raw) throw new HttpError(401, "API key required", "UNAUTHORIZED");
  const key = await db.collection("apiKeys").findOne({ hashedKey: hashApiKey(raw) });
  if (!key || key.revokedAt) throw new HttpError(401, "API key is invalid", "UNAUTHORIZED");
  if (key.expiresAt instanceof Date && key.expiresAt.getTime() <= Date.now()) {
    throw new HttpError(401, "API key is expired", "UNAUTHORIZED");
  }
  const user = await db.collection<UserDoc>("users").findOne({ _id: key.createdBy, ...activeUserClause() });
  if (!user) throw new HttpError(401, "API key is invalid", "UNAUTHORIZED");
  return {
    type: "apikey",
    userId: user._id,
    email: user.email,
    apiKeyId: key._id as ObjectId,
    grants: Array.isArray(key.permissions) ? key.permissions.map(String) : [],
  };
}

export async function resolveTenantContext(
  db: Db,
  orgIdParam: string,
  actor: Actor,
): Promise<{ org: OrganizationDoc }> {
  const orgId = parseObjectId(orgIdParam);
  if (!orgId) throw new HttpError(400, "Invalid organization id", "INVALID_ORG_ID");
  const org = await db.collection<OrganizationDoc>("organizations").findOne({
    _id: orgId,
    organizationId: orgId,
  });
  if (!org) throw new HttpError(404, "Organization not found", "ORG_NOT_FOUND");
  if (org.status === "suspended" || org.status === "deactivated") {
    throw new HttpError(403, "Organization is not active", "ORG_UNAVAILABLE");
  }
  if (actor.type === "apikey") {
    const key = await db.collection("apiKeys").findOne({
      _id: actor.apiKeyId,
      organizationId: orgId,
      revokedAt: null,
    });
    if (!key) throw new HttpError(403, "No organization membership", "NO_ORG_MEMBERSHIP");
    return { org };
  }
  if (await isSuperadmin(db, actor.userId)) return { org };
  const membership = await db.collection("memberships").findOne({
    userId: actor.userId,
    organizationId: orgId,
    ...activeMembershipClause(),
  });
  if (!membership) throw new HttpError(403, "No organization membership", "NO_ORG_MEMBERSHIP");
  return { org };
}

/** Everything a role allows, as stored. */
export async function rolePermissions(db: Db, roleIds: ObjectId[]): Promise<Set<string>> {
  const links = await db.collection("rolePermissions").find({ roleId: { $in: roleIds } }).toArray();
  const permissionIds = links.map((link) => link.permissionId as ObjectId);
  const permissions = await db.collection("permissions").find({ _id: { $in: permissionIds } }).toArray();
  return new Set(permissions.map((permission) => String(permission.key)));
}

export async function permissionSet(db: Db, actor: Actor, orgId: ObjectId): Promise<Set<string>> {
  const held = await heldPermissions(db, actor.userId, orgId);
  if (actor.type === "apikey") {
    return new Set(actor.grants.filter((key) => held.has(key)));
  }
  return held;
}

async function heldPermissions(db: Db, userId: ObjectId, orgId: ObjectId): Promise<Set<string>> {
  if (await isSuperadmin(db, userId)) {
    const rows = await db.collection("permissions").find({ key: { $in: [...PERMISSIONS] } }).toArray();
    return new Set(rows.map((row) => String(row.key)));
  }
  const memberships = await db
    .collection("memberships")
    .find({ userId, organizationId: orgId, ...activeMembershipClause() })
    .toArray();
  if (memberships.length === 0) return new Set();
  return rolePermissions(db, memberships.map((membership) => membership.roleId as ObjectId));
}

export async function isSuperadmin(db: Db, userId: ObjectId): Promise<boolean> {
  const role = await db.collection("roles").findOne({ name: "superadmin" });
  if (!role) return false;
  const membership = await db.collection("memberships").findOne({
    userId,
    roleId: role._id,
    organizationId: null,
    ...activeMembershipClause(),
  });
  return Boolean(membership);
}

/** The guard for every platform route. An API key belongs to one organization, so it never passes. */
export async function requireSuperadmin(ctx: RequestContext): Promise<Actor> {
  const actor = await requireAuth(ctx);
  if (actor.type !== "user" || !(await isSuperadmin(ctx.db, actor.userId))) {
    throw new HttpError(403, "Superadmin required", "INSUFFICIENT_PERMISSION");
  }
  if (!(await checkUserRateLimit(actor.userId)).ok) throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
  return actor;
}

export async function runTenant(
  ctx: RequestContext,
  orgIdParam: string,
  permission: string,
  run: (tenant: TenantContext) => Promise<Response>,
): Promise<Response> {
  const actor = await requireAuth(ctx);
  const tenant = await authorizeTenant(ctx.db, orgIdParam, actor, permission);
  if (!(await checkRateLimit(tenant.orgId, actor.userId)).ok) {
    throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
  }
  return run({ ...ctx, ...tenant });
}

export async function authorizeTenant(db: Db, orgIdParam: string, actor: Actor, permission: string) {
  const { org } = await resolveTenantContext(db, orgIdParam, actor);
  const permissions = await permissionSet(db, actor, org._id);
  if (!permissions.has(permission)) {
    throw new HttpError(403, "Missing permission", "INSUFFICIENT_PERMISSION");
  }
  return { actor, orgId: org._id, org, permissions };
}

export async function auditMutation(
  tenant: TenantContext,
  action: string,
  resourceType: string,
  resourceId: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  await logAudit(tenant.db, {
    organizationId: tenant.orgId,
    actor: {
      userId: tenant.actor.userId.toHexString(),
      type: tenant.actor.type === "apikey" ? "apikey" : "user",
    },
    action,
    resourceType,
    resourceId,
    before,
    after,
    metadata: requestMeta(tenant.request, tenant.requestId),
  });
}
