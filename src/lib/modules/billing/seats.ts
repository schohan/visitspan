import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError } from "@/lib/errors";
import { activeMembershipClause, type BillingDoc, type PlanName } from "@/lib/types";

export async function countActiveSeats(db: Db, orgId: ObjectId): Promise<number> {
  const ids = await db.collection("memberships").distinct("userId", {
    organizationId: orgId,
    ...activeMembershipClause(),
  });
  return ids.length;
}

export async function syncSeats(db: Db, orgId: ObjectId): Promise<number> {
  const currentSeats = await countActiveSeats(db, orgId);
  await db.collection<BillingDoc>("billingAccounts").updateOne(
    { organizationId: orgId },
    { $set: { "usage.currentSeats": currentSeats, updatedAt: new Date() } },
  );
  return currentSeats;
}

export async function billingFor(db: Db, orgId: ObjectId): Promise<BillingDoc> {
  const billing = await db.collection<BillingDoc>("billingAccounts").findOne({ organizationId: orgId });
  if (!billing) throw new HttpError(404, "Billing account not found", "BILLING_NOT_FOUND");
  return billing;
}

export async function assertSeatAvailable(db: Db, orgId: ObjectId, email: string): Promise<void> {
  const billing = await billingFor(db, orgId);
  const user = await db.collection("users").findOne({ email });
  if (user) {
    const already = await db.collection("memberships").findOne({
      userId: user._id,
      organizationId: orgId,
      ...activeMembershipClause(),
    });
    if (already) return;
  }
  const seats = await countActiveSeats(db, orgId);
  const pending = await db.collection("invites").countDocuments({
    organizationId: orgId,
    acceptedAt: null,
    expiresAt: { $gt: new Date() },
    email: { $ne: email },
  });
  if (seats + pending >= billing.limits.maxSeats) {
    throw new HttpError(403, "Seat limit reached", "SEAT_LIMIT");
  }
}

export function isPlan(value: string): value is PlanName {
  return value === "free" || value === "team" || value === "platform" || value === "enterprise";
}
