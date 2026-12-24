import type { Db } from "mongodb";
import { ensureReportingIndexes } from "@/lib/features/reporting-assistant/storage";
import { ensureDiagnosticIndexes, ensureVideoProcessingIndexes } from "@/lib/features/video-processing/indexes";
import { ensureDiscountIndexes } from "@/lib/modules/billing/discounts";
import { ensurePremisesIndexes } from "@/lib/modules/premises/indexes";

/** Add new migrations at the end. The app does not start until every one has run. */
const MIGRATIONS: [id: string, run: (db: Db) => Promise<unknown>][] = [
  ["0001-platform-indexes", applyPlatformIndexes],
  ["0002-video-processing-indexes", ensureVideoProcessingIndexes],
  ["0003-premises-indexes", ensurePremisesIndexes],
  ["0004-reporting-assistant", ensureReportingIndexes],
  ["0005-diagnostic-indexes", ensureDiagnosticIndexes],
  // Older audit rows kept the invitation link, which lets anyone holding it join.
  ["0006-remove-audit-invite-links", (db) =>
    db.collection("auditLogs").updateMany({ "after.acceptPath": { $exists: true } }, { $unset: { "after.acceptPath": "" } })],
  ["0007-discount-codes", ensureDiscountIndexes],
];

export async function runMigrations(db: Db): Promise<void> {
  for (const [id, run] of MIGRATIONS) await applyMigration(db, id, () => run(db));
}

export async function isMigrated(db: Db): Promise<boolean> {
  const ids = MIGRATIONS.map(([id]) => id);
  return (await db.collection("schemaMigrations").distinct("id", { id: { $in: ids } })).length === ids.length;
}

async function applyMigration(db: Db, id: string, run: () => Promise<unknown>): Promise<void> {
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
