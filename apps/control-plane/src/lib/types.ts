import type { Db, Document } from "mongodb";
import { ObjectId } from "mongodb";

export const PERMISSIONS = [
  "org.manage",
  "org.view",
  "team.create",
  "team.read",
  "team.update",
  "team.delete",
  "team.view",
  "team.manage",
  "member.invite",
  "member.remove",
  "member.manage",
  "billing.manage",
  "billing.view",
  "audit.read",
  "apikey.create",
  "apikey.revoke",
  "location.view",
  "location.manage",
  "camera.view",
  "camera.manage",
  "person.view",
  "person.manage",
  "event.view",
  "event.correct",
  "visit.view",
  "visit.manage",
  "analytics.view",
  "pipeline.view",
  "pipeline.manage",
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

export const ROLE_NAMES = ["superadmin", "org_admin", "org_member", "team_admin", "team_member", "viewer", "location_admin", "reviewer", "analyst"] as const;

export type RoleName = (typeof ROLE_NAMES)[number];

const ORG_ADMIN: PermissionKey[] = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<RoleName, readonly PermissionKey[]> = {
  superadmin: PERMISSIONS,
  org_admin: ORG_ADMIN,
  org_member: [
    "org.view",
    "team.view",
    "location.view",
    "camera.view",
    "person.view",
    "event.view",
    "event.correct",
    "visit.view",
    "analytics.view",
  ],
  team_admin: [
    "team.view",
    "team.manage",
    "member.invite",
    "location.view",
    "location.manage",
    "camera.view",
    "camera.manage",
    "person.view",
    "person.manage",
    "event.view",
    "event.correct",
    "visit.view",
    "visit.manage",
    "analytics.view",
    "pipeline.view",
  ],
  team_member: ["team.view", "location.view", "analytics.view"],
  viewer: [
    "org.view",
    "team.view",
    "billing.view",
    "audit.read",
    "location.view",
    "camera.view",
    "person.view",
    "event.view",
    "visit.view",
    "analytics.view",
    "pipeline.view",
  ],
  location_admin: [
    "org.view",
    "location.view",
    "location.manage",
    "camera.view",
    "camera.manage",
    "person.view",
    "person.manage",
    "event.view",
    "visit.view",
    "analytics.view",
    "pipeline.view",
    "pipeline.manage",
  ],
  reviewer: [
    "org.view",
    "location.view",
    "camera.view",
    "person.view",
    "event.view",
    "event.correct",
    "visit.view",
    "visit.manage",
    "analytics.view",
  ],
  analyst: [
    "org.view",
    "location.view",
    "camera.view",
    "person.view",
    "event.view",
    "visit.view",
    "analytics.view",
    "pipeline.view",
  ],
};

export const ASSIGNABLE_ROLES: readonly RoleName[] = ["org_admin", "org_member", "team_admin", "team_member", "viewer", "location_admin", "reviewer", "analyst"];

export type UserDoc = {
  _id: ObjectId;
  email: string;
  name: string;
  authUserId: string;
  deletedAt: Date | null;
  /** Set while a superadmin has suspended the account. Older accounts have no value. */
  suspendedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type OrganizationDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  name: string;
  slug: string;
  ownerId: ObjectId;
  plan: PlanName;
  settings: {
    region: string;
    timezone: string;
    biometricProcessing?: boolean;
    detectionConfidence?: number | null;
    samplingFps?: number | null;
    retention?: {
      videoDays: number | null;
      faceImageDays: number | null;
      embeddingDays: number | null;
      eventDays?: number | null;
    };
  };
  status: "active" | "suspended" | "deactivated";
  createdAt: Date;
  updatedAt: Date;
};

export type PlanName = "free" | "team" | "platform" | "enterprise";

export type TeamDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  name: string;
  slug: string;
  createdAt: Date;
  updatedAt: Date;
};

export type MembershipDoc = {
  _id: ObjectId;
  userId: ObjectId;
  organizationId: ObjectId | null;
  teamId: ObjectId | null;
  roleId: ObjectId;
  status: "active" | "deactivated" | "deleted";
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type InviteDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  email: string;
  roleId: ObjectId;
  teamId: ObjectId | null;
  token: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdBy: ObjectId;
  createdAt: Date;
};

export type BillingDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  plan: PlanName;
  limits: { maxSeats: number; maxTeams: number };
  usage: { currentSeats: number };
  status: "active";
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ApiKeyDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  name: string;
  hashedKey: string;
  prefix: string;
  permissions: string[];
  createdBy: ObjectId;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type AuditDoc = {
  organizationId: ObjectId | null;
  /** `assumedRole` is set when a superadmin made the change while acting with that role. */
  actor: { userId: string; type: "user" | "system" | "apikey"; assumedRole?: RoleName };
  action: string;
  resourceType: string;
  resourceId: string;
  before: unknown;
  after: unknown;
  metadata: { ip: string; userAgent: string; correlationId: string };
  timestamp: Date;
};

/** One sign-in, kept for 90 days. Sessions disappear when they end, so they cannot show history. */
export type SignInDoc = {
  authUserId: string;
  at: Date;
  ip: string;
  userAgent: string;
};

/** The role a superadmin is acting with in one organization. It belongs to one sign-in, so signing out ends it. */
export type AssumedRoleDoc = {
  /** The Better Auth session. */
  _id: string;
  userId: ObjectId;
  organizationId: ObjectId;
  role: RoleName;
  startedAt: Date;
  expiresAt: Date;
};

/** Accounts that may use the app. Every check of who a person is goes through this. */
export function activeUserClause() {
  return { deletedAt: null, suspendedAt: null };
}

export function activeMembershipClause(): Document {
  return {
    status: { $nin: ["deactivated", "deleted"] },
    deletedAt: { $not: { $type: "date" } },
  };
}

export function iso(value: Date | null | undefined): string | null {
  if (!value) return null;
  return value.toISOString();
}

export function publicOrganization(org: OrganizationDoc) {
  return {
    id: org._id.toHexString(),
    name: org.name,
    slug: org.slug,
    plan: org.plan,
    status: org.status,
    settings: org.settings,
    createdAt: iso(org.createdAt),
    updatedAt: iso(org.updatedAt),
  };
}

export function publicTeam(team: TeamDoc) {
  return {
    id: team._id.toHexString(),
    organizationId: team.organizationId.toHexString(),
    name: team.name,
    slug: team.slug,
    createdAt: iso(team.createdAt),
    updatedAt: iso(team.updatedAt),
  };
}

export function publicMembership(membership: MembershipDoc, roleName: string) {
  return {
    id: membership._id.toHexString(),
    userId: membership.userId.toHexString(),
    organizationId: membership.organizationId?.toHexString() ?? null,
    teamId: membership.teamId?.toHexString() ?? null,
    role: roleName,
    status: membership.status,
    deletedAt: iso(membership.deletedAt),
  };
}

export async function roleName(db: Db, roleId: ObjectId): Promise<string> {
  const role = await db.collection("roles").findOne({ _id: roleId });
  return typeof role?.name === "string" ? role.name : "unknown";
}
