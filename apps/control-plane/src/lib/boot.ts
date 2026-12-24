import type { Db } from "mongodb";
import { getAuth } from "@/lib/auth";
import { logInfo, outsideRequest } from "@/lib/log";
import { logAudit } from "@/lib/middleware/audit";
import { isSuperadmin } from "@/lib/middleware/tenant";
import { grantSuperadmin } from "@/lib/modules/admin/superadmins";
import { HttpError } from "@/lib/errors";
import { isMigrated, runMigrations } from "@/lib/db/migrate";
import { seedPlatform } from "@/lib/modules/rbac/seed";
import { settings } from "@/lib/settings";
import type { UserDoc } from "@/lib/types";

let stopDaily: (() => void) | undefined;
let bootPromise: Promise<void> | null = null;

export function resetBoot(): void {
  stopDaily?.();
  bootPromise = null;
}

export function bootOnce(): Promise<void> {
  if (!bootPromise) {
    bootPromise = getMongoAndBoot().catch((error: unknown) => {
      bootPromise = null;
      throw error;
    });
  }
  return bootPromise;
}

async function getMongoAndBoot(): Promise<void> {
  const { getMongoDb } = await import("@/lib/db-config");
  const db = await getMongoDb();
  // A release runs migrations before it starts the app. `pnpm dev` runs them here.
  if (!settings.isProductionBuild) await runBoot(db);
  else if (!(await isMigrated(db))) throw new Error("The database is missing migrations. Run the release step.");
  if (!settings.isTest) {
    const { startDailyReports } = await import("@/lib/modules/premises/daily");
    // The first request starts this timer, which then runs for as long as the app.
    stopDaily = outsideRequest(() => startDailyReports(db));
  }
}

/** Everything a database needs before the app can use it. Safe to run again. */
export async function runBoot(db: Db, report?: (line: string) => void): Promise<void> {
  await runMigrations(db, { report });
  await runSeeds(db);
}

/** Roles, permissions, plan limits and the first superadmin. */
export async function runSeeds(db: Db): Promise<void> {
  await seedPlatform(db);
  await ensureSuperadmin(db);
}

async function ensureSuperadmin(db: Db): Promise<void> {
  const role = await db.collection("roles").findOne({ name: "superadmin" });
  if (!role) throw new Error("superadmin role is missing after seed");

  const existing = await db.collection("memberships").findOne({
    roleId: role._id,
    organizationId: null,
    status: { $nin: ["deactivated", "deleted"] },
  });
  const email = settings.bootstrapEmail;
  if (existing) {
    const named = email ? await db.collection<UserDoc>("users").findOne({ email }) : null;
    if (email && !(named && await isSuperadmin(db, named._id))) {
      logInfo({ code: "BOOTSTRAP_ADMIN_UNUSED", msg: "BOOTSTRAP_ADMIN_EMAIL is not a superadmin. It only applies while there is none. Use the superadmin command to add one." });
    }
    return;
  }

  const password = settings.bootstrapPassword;
  if (!email || !password) {
    throw new Error("BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD are required when no superadmin exists");
  }

  const { user, created } = await ensureSuperadminAccount(db, email, password);

  // Only reached when nobody holds the role, so this also restores a removed membership.
  await grantSuperadmin(db, user._id);
  await logAudit(db, {
    organizationId: null,
    actor: { userId: user._id.toHexString(), type: "system" },
    action: "system.bootstrap",
    resourceType: "membership",
    resourceId: user._id.toHexString(),
    before: null,
    after: { role: "superadmin", accountCreated: created },
    metadata: { ip: "", userAgent: "", correlationId: "boot" },
  });
}

/** Creates the sign-in account if it is missing. An account that already exists keeps its password. */
async function ensureSuperadminAccount(db: Db, email: string, password: string) {
  const context = await (await getAuth()).$context;
  const found = await context.internalAdapter.findUserByEmail(email);
  let authUserId = found?.user.id;
  if (!authUserId || !(await context.internalAdapter.findCredentialAccount(authUserId))) {
    if (password.length < context.password.config.minPasswordLength) {
      throw new Error(`BOOTSTRAP_ADMIN_PASSWORD must be at least ${context.password.config.minPasswordLength} characters`);
    }
    // The operator chose this address, so it needs no verification email. Email may not work yet.
    authUserId ??= (await context.internalAdapter.createUser({ email, name: "Platform Admin", emailVerified: true }, { method: "email-password" })).id;
    await context.internalAdapter.createAccount({
      userId: authUserId, providerId: "credential", accountId: authUserId, password: await context.password.hash(password),
    });
  }

  const now = new Date();
  const user = await db.collection<UserDoc>("users").findOneAndUpdate(
    { email },
    { $setOnInsert: { email, name: "Platform Admin", createdAt: now }, $set: { authUserId, deletedAt: null, suspendedAt: null, updatedAt: now } },
    { upsert: true, returnDocument: "after" },
  );
  if (!user) throw new Error("Superadmin profile was not created");
  return { user, created: !found };
}

export function assertRoleMutable(role: { isSystem?: boolean }): void {
  if (role.isSystem) {
    throw new HttpError(403, "System roles cannot be renamed or deleted", "SYSTEM_ROLE");
  }
}
