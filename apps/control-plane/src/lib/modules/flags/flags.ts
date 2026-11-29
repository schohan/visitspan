import type { Db } from "mongodb";
import { ObjectId } from "mongodb";

export async function resolveFlag(
  db: Db,
  key: string,
  orgId: ObjectId | null,
  tier: string | null,
): Promise<unknown> {
  if (orgId) {
    const orgFlag = await db.collection("systemConfig").findOne({
      key,
      scope: "org",
      scopeId: orgId.toHexString(),
    });
    if (orgFlag) return orgFlag.value;
  }
  if (tier) {
    const tierFlag = await db.collection("systemConfig").findOne({
      key,
      scope: "tier",
      scopeId: tier,
    });
    if (tierFlag) return tierFlag.value;
  }
  const globalFlag = await db.collection("systemConfig").findOne({
    key,
    scope: "global",
    scopeId: null,
  });
  return globalFlag?.value;
}
