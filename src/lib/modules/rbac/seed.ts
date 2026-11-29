import type { Db } from "mongodb";
import { PERMISSIONS, ROLE_NAMES, ROLE_PERMISSIONS, type PlanName } from "@/lib/types";

const PLANS: PlanName[] = ["free", "team", "platform", "enterprise"];

const TIER_LIMITS: Record<PlanName, { maxSeats: number; maxTeams: number }> = {
  free: { maxSeats: 5, maxTeams: 3 },
  team: { maxSeats: 25, maxTeams: 10 },
  platform: { maxSeats: 100, maxTeams: 25 },
  enterprise: { maxSeats: 500, maxTeams: 100 },
};

type FlagSeed = {
  key: string;
  value: unknown;
  valueType: "boolean" | "json";
  scope: "global" | "tier" | "org";
  scopeId: string | null;
};

function flagSeeds(): FlagSeed[] {
  const rows: FlagSeed[] = [
    { key: "enableBillingCheckout", value: false, valueType: "boolean", scope: "global", scopeId: null },
    { key: "enableSsoSaml", value: false, valueType: "boolean", scope: "global", scopeId: null },
  ];
  for (const plan of PLANS) {
    rows.push({
      key: "enableSsoSaml",
      value: plan === "enterprise",
      valueType: "boolean",
      scope: "tier",
      scopeId: plan,
    });
    rows.push({
      key: "tierLimits",
      value: TIER_LIMITS[plan],
      valueType: "json",
      scope: "tier",
      scopeId: plan,
    });
  }
  return rows;
}

export async function seedPlatform(db: Db): Promise<void> {
  const permissions = db.collection("permissions");
  for (const key of PERMISSIONS) {
    await permissions.updateOne({ key }, { $setOnInsert: { key, createdAt: new Date() } }, { upsert: true });
  }

  const roles = db.collection("roles");
  for (const name of ROLE_NAMES) {
    await roles.updateOne(
      { name },
      { $setOnInsert: { name, isSystem: true, createdAt: new Date() } },
      { upsert: true },
    );
  }

  const roleDocs = await roles.find({ name: { $in: [...ROLE_NAMES] } }).toArray();
  const permissionDocs = await permissions.find({ key: { $in: [...PERMISSIONS] } }).toArray();
  const roleByName = new Map(roleDocs.map((role) => [String(role.name), role._id]));
  const permissionByKey = new Map(permissionDocs.map((permission) => [String(permission.key), permission._id]));
  const links = db.collection("rolePermissions");

  for (const name of ROLE_NAMES) {
    const roleId = roleByName.get(name);
    if (!roleId) continue;
    for (const key of ROLE_PERMISSIONS[name]) {
      const permissionId = permissionByKey.get(key);
      if (!permissionId) continue;
      await links.updateOne({ roleId, permissionId }, { $setOnInsert: { roleId, permissionId } }, { upsert: true });
    }
  }

  const config = db.collection("systemConfig");
  for (const row of flagSeeds()) {
    await config.updateOne(
      { key: row.key, scope: row.scope, scopeId: row.scopeId },
      { $setOnInsert: { ...row, createdAt: new Date() } },
      { upsert: true },
    );
  }
}

export async function tierLimits(db: Db, plan: PlanName): Promise<{ maxSeats: number; maxTeams: number }> {
  const row = await db.collection("systemConfig").findOne({ key: "tierLimits", scope: "tier", scopeId: plan });
  const value = row?.value;
  if (
    value &&
    typeof value === "object" &&
    "maxSeats" in value &&
    "maxTeams" in value &&
    typeof value.maxSeats === "number" &&
    typeof value.maxTeams === "number"
  ) {
    return { maxSeats: value.maxSeats, maxTeams: value.maxTeams };
  }
  return TIER_LIMITS[plan];
}
