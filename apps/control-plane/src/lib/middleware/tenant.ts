import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { getAuth } from "@/lib/auth";
import { HttpError, jsonError, safeErrorMessage } from "@/lib/errors";
import { logContext, logError, logInfo, tagLog, withLogContext } from "@/lib/log";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { checkRateLimit, checkUserRateLimit } from "@/lib/middleware/rate-limit";
import { hashApiKey } from "@/lib/modules/apikey/keys";
import {
  PERMISSIONS, activeMembershipClause, activeUserClause,
  type AssumedRoleDoc, type AuditDoc, type OrganizationDoc, type PermissionKey, type RoleName, type UserDoc,
} from "@/lib/types";
import { parseObjectId } from "@/lib/validate";

export type Actor =
  /** `sessionId` is missing for background work, which runs for a person who is not there. */
  | { type: "user"; userId: ObjectId; email: string; sessionId?: string }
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
} & Access;

/** What a person may do in one organization. */
export type Access = {
  permissions: Set<string>;
  /** The role a superadmin is acting with here. */
  assumedRole: RoleName | null;
  /** A superadmin who has not assumed a role here. They manage who gets in, from the platform pages. */
  platform: boolean;
  /** False for a superadmin who has no role here at all, so they are asked to assume one. */
  inside: boolean;
};

/** All a superadmin can do in an organization before assuming a role: manage who gets in. */
const PLATFORM_PERMISSIONS: readonly PermissionKey[] = ["member.invite", "member.manage"];

export async function withRequest(
  request: Request,
  run: (ctx: RequestContext) => Promise<Response>,
): Promise<Response> {
  // In the running app the middleware has chosen the ID, and writes the line for the request.
  const known = logContext();
  if (known) return answer(request, known.requestId, run);
  const headerId = request.headers.get("x-request-id")?.trim();
  const requestId = headerId && headerId.length <= 200 ? headerId : crypto.randomUUID();
  return withLogContext({ requestId }, async () => {
    const started = Date.now();
    const response = await answer(request, requestId, run);
    logInfo({ method: request.method, path: new URL(request.url).pathname, status: response.status, ms: Date.now() - started });
    return response;
  });
}

async function answer(request: Request, requestId: string, run: (ctx: RequestContext) => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    const { getMongoDb } = await import("@/lib/db-config");
    const db = await getMongoDb();
    response = await run({ request, requestId, db });
  } catch (error) {
    if (error instanceof HttpError) {
      response = jsonError(error.status, error.message, error.code);
    } else {
      logError({ msg: safeErrorMessage(error) });
      response = jsonError(500, "Unexpected error", "INTERNAL");
    }
  }
  const headers = new Headers(response.headers);
  headers.set("x-request-id", requestId);
  return new Response(response.body, { status: response.status, headers });
}

export async function requireAuth(ctx: RequestContext): Promise<Actor> {
  const actor = await identify(ctx);
  tagLog({ userId: actor.userId.toHexString(), accountId: undefined });
  return actor;
}

async function identify(ctx: RequestContext): Promise<Actor> {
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
  return { type: "user", userId: user._id, email: user.email, sessionId: session.session.id };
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
  tagLog({ organizationId: orgId.toHexString() });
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

export async function accessIn(db: Db, actor: Actor, orgId: ObjectId): Promise<Access> {
  const access = await heldAccess(db, actor, orgId);
  if (actor.type !== "apikey") return access;
  return { ...access, permissions: new Set(actor.grants.filter((key) => access.permissions.has(key))) };
}

async function heldAccess(db: Db, actor: Actor, orgId: ObjectId): Promise<Access> {
  const none = { assumedRole: null, platform: false, inside: true };
  const superadmin = await isSuperadmin(db, actor.userId);
  if (superadmin && (actor.type === "apikey" || !actor.sessionId)) {
    // Keys and folder connections a superadmin made keep working. Each has its own limits.
    return { ...none, permissions: new Set(PERMISSIONS) };
  }
  if (superadmin && actor.type === "user") {
    const assumed = await assumedRole(db, actor);
    if (assumed?.organizationId.equals(orgId)) {
      // Exactly what that role allows, so the superadmin sees what its holder sees.
      const role = await db.collection("roles").findOne({ name: assumed.role });
      return { permissions: role ? await rolePermissions(db, [role._id]) : new Set(), assumedRole: assumed.role, platform: false, inside: true };
    }
  }
  const memberships = await db
    .collection("memberships")
    .find({ userId: actor.userId, organizationId: orgId, ...activeMembershipClause() })
    .toArray();
  const permissions = memberships.length > 0
    ? await rolePermissions(db, memberships.map((membership) => membership.roleId as ObjectId))
    : new Set<string>();
  if (!superadmin) return { ...none, permissions };
  return { assumedRole: null, platform: true, inside: memberships.length > 0, permissions: new Set([...permissions, ...PLATFORM_PERMISSIONS]) };
}

/** The role this sign-in is acting with. MongoDB deletes old ones late, so the time is checked here. */
export async function assumedRole(db: Db, who: { userId: ObjectId; sessionId?: string }): Promise<AssumedRoleDoc | null> {
  if (!who.sessionId) return null;
  return db.collection<AssumedRoleDoc>("assumedRoles").findOne({ _id: who.sessionId, userId: who.userId, expiresAt: { $gt: new Date() } });
}

/** Keys and connections work long after the visit ends, so the tenant's own people make them. */
export function refuseWhileActing(tenant: Access): void {
  if (tenant.assumedRole) throw new HttpError(403, "You cannot create this while acting in a role. Ask someone in the organization to do it.", "NOT_WHILE_ACTING");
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
  /** Null when a role in the organization is enough. */
  permission: string | null,
  run: (tenant: TenantContext) => Promise<Response>,
): Promise<Response> {
  const actor = await requireAuth(ctx);
  const tenant = await authorizeTenant(ctx.db, orgIdParam, actor, permission);
  if (!(await checkRateLimit(tenant.orgId, actor.userId)).ok) {
    throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
  }
  return run({ ...ctx, ...tenant });
}

export async function authorizeTenant(db: Db, orgIdParam: string, actor: Actor, permission: string | null) {
  const { org } = await resolveTenantContext(db, orgIdParam, actor);
  const access = await accessIn(db, actor, org._id);
  requirePermission(access, permission);
  return { actor, orgId: org._id, org, ...access };
}

export function requirePermission(access: Access, permission: string | null): void {
  if (permission !== null && access.permissions.has(permission)) return;
  if (!access.inside) throw new HttpError(403, "Assume a role to open this organization", "ROLE_REQUIRED");
  if (permission !== null) throw new HttpError(403, "Missing permission", "INSUFFICIENT_PERMISSION");
}

/** Who made a change, for its audit record. */
export function auditActor({ actor, assumedRole }: Pick<TenantContext, "actor" | "assumedRole">): AuditDoc["actor"] {
  return { userId: actor.userId.toHexString(), type: actor.type, ...(assumedRole ? { assumedRole } : {}) };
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
    actor: auditActor(tenant),
    action,
    resourceType,
    resourceId,
    before,
    after,
    metadata: requestMeta(tenant.request, tenant.requestId),
  });
}
