import type { Db } from "mongodb";

export async function platformIndexes(db: Db): Promise<void> {
  await db.collection("users").createIndex({ email: 1 }, { unique: true });
  await db.collection("organizations").createIndex({ slug: 1 }, { unique: true });
  await db.collection("permissions").createIndex({ key: 1 }, { unique: true });
  await db.collection("roles").createIndex({ name: 1 }, { unique: true });
  await db.collection("invites").createIndex({ token: 1 }, { unique: true });
  await db.collection("invites").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection("apiKeys").createIndex({ hashedKey: 1 }, { unique: true });
  await db.collection("memberships").createIndex({ userId: 1, organizationId: 1, teamId: 1 }, { unique: true });
  await db.collection("teams").createIndex({ organizationId: 1, slug: 1 }, { unique: true });
  await db.collection("teams").createIndex({ organizationId: 1, name: 1 }, { unique: true });
  await db.collection("auditLogs").createIndex({ organizationId: 1, timestamp: 1 });
  await db.collection("billingAccounts").createIndex({ organizationId: 1 }, { unique: true });
  await db.collection("rolePermissions").createIndex({ roleId: 1, permissionId: 1 }, { unique: true });
  await db.collection("systemConfig").createIndex({ key: 1, scope: 1, scopeId: 1 }, { unique: true });
}
