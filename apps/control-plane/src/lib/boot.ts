import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { getAuth } from "@/lib/auth";
import { logAudit } from "@/lib/middleware/audit";
import { HttpError } from "@/lib/errors";
import { isMigrated, runMigrations } from "@/lib/modules/rbac/migrate";
import { seedPlatform } from "@/lib/modules/rbac/seed";
import { settings } from "@/lib/settings";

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
    stopDaily = startDailyReports(db);
  }
}

export async function runBoot(db: Db): Promise<void> {
  await runMigrations(db);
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
  if (existing) return;

  const email = settings.bootstrapEmail;
  const password = settings.bootstrapPassword;
  if (!email || !password) {
    throw new Error("BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD are required when no superadmin exists");
  }

  const auth = await getAuth();
  try {
    await auth.api.signUpEmail({
      body: { email, password, name: "Platform Admin" },
    });
  } catch {
    // The auth user may already exist from a previous partial boot.
  }

  const authUser = await db.collection("user").findOne({ email });
  if (!authUser) throw new Error("Superadmin auth user was not created");
  const authUserId = authUser._id instanceof ObjectId ? authUser._id.toHexString() : String(authUser._id);

  const now = new Date();
  await db.collection("users").updateOne(
    { email },
    {
      $setOnInsert: {
        email,
        deletedAt: null,
        createdAt: now,
      },
      $set: { authUserId, name: "Platform Admin", updatedAt: now },
    },
    { upsert: true },
  );

  const user = await db.collection("users").findOne({ email });
  if (!user) throw new Error("Superadmin profile was not created");

  const membership = await db.collection("memberships").findOne({
    userId: user._id,
    organizationId: null,
    teamId: null,
  });
  if (!membership) {
    await db.collection("memberships").insertOne({
      userId: user._id,
      organizationId: null,
      teamId: null,
      roleId: role._id,
      status: "active",
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    await logAudit(db, {
      organizationId: null,
      actor: { userId: user._id.toHexString(), type: "system" },
      action: "system.bootstrap",
      resourceType: "membership",
      resourceId: user._id.toHexString(),
      before: null,
      after: { role: "superadmin" },
      metadata: { ip: "", userAgent: "", correlationId: "boot" },
    });
  }
}

export function assertRoleMutable(role: { isSystem?: boolean }): void {
  if (role.isSystem) {
    throw new HttpError(403, "System roles cannot be renamed or deleted", "SYSTEM_ROLE");
  }
}
