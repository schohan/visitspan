import type { Db } from "mongodb";
import { ensureReportingIndexes } from "@/lib/features/reporting-assistant/storage";
import { ensureDiagnosticIndexes, ensureVideoProcessingIndexes } from "@/lib/features/video-processing/indexes";
import { ensurePremisesIndexes } from "@/lib/modules/premises/indexes";

/** Rename this with each new migration. A release waits for it. */
const LATEST_MIGRATION = "0006-remove-audit-invite-links";

export async function runMigrations(db: Db): Promise<void> {
  await applyMigration(db, "0001-platform-indexes", async () => {
    await applyPlatformIndexes(db);
  });
  await applyMigration(db, "0002-video-processing-indexes", async () => {
    await ensureVideoProcessingIndexes(db);
  });
  await applyMigration(db, "0003-premises-indexes", async () => {
    await ensurePremisesIndexes(db);
  });
  await applyMigration(db, "0004-reporting-assistant", async () => {
    await ensureReportingIndexes(db);
  });
  await applyMigration(db, "0005-diagnostic-indexes", async () => {
    await ensureDiagnosticIndexes(db);
  });
  await applyMigration(db, LATEST_MIGRATION, async () => {
    // Older audit rows kept the invitation link, which lets anyone holding it join.
    await db.collection("auditLogs").updateMany({ "after.acceptPath": { $exists: true } }, { $unset: { "after.acceptPath": "" } });
  });
}

export async function isMigrated(db: Db): Promise<boolean> {
  return (await db.collection("schemaMigrations").findOne({ id: LATEST_MIGRATION })) !== null;
}

async function applyMigration(db: Db, id: string, run: () => Promise<void>): Promise<void> {
  const migrations = db.collection("schemaMigrations");
  const existing = await migrations.findOne({ id });
  if (existing) return;
  await run();
  await migrations.insertOne({ id, appliedAt: new Date() });
}

async function applyPlatformIndexes(db: Db): Promise<void> {
  await db.collection("users").createIndex({ email: 1 }, { unique: true });
  await db.collection("organizations").createIndex({ slug: 1 }, { unique: true });
  await db.collection("permissions").createIndex({ key: 1 }, { unique: true });
  await db.collection("roles").createIndex({ name: 1 }, { unique: true });
  await db.collection("invites").createIndex({ token: 1 }, { unique: true });
  await db.collection("invites").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection("apiKeys").createIndex({ hashedKey: 1 }, { unique: true });
  await db.collection("memberships").createIndex(
    { userId: 1, organizationId: 1, teamId: 1 },
    { unique: true },
  );
  await db.collection("teams").createIndex({ organizationId: 1, slug: 1 }, { unique: true });
  await db.collection("teams").createIndex({ organizationId: 1, name: 1 }, { unique: true });
  await db.collection("auditLogs").createIndex({ organizationId: 1, timestamp: 1 });
  await db.collection("billingAccounts").createIndex({ organizationId: 1 }, { unique: true });
  await db.collection("rolePermissions").createIndex({ roleId: 1, permissionId: 1 }, { unique: true });
  await db.collection("systemConfig").createIndex({ key: 1, scope: 1, scopeId: 1 }, { unique: true });
}
