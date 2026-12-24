import type { Db, ObjectId } from "mongodb";
import { HttpError } from "@/lib/errors";
import { activeMembershipClause, activeUserClause, type AssumedRoleDoc, type MembershipDoc } from "@/lib/types";

const memberships = (db: Db) => db.collection<MembershipDoc>("memberships");

async function superadminRole(db: Db): Promise<ObjectId> {
  const role = await db.collection("roles").findOne({ name: "superadmin" });
  if (!role) throw new Error("superadmin role is missing after seed");
  return role._id;
}

/** Also brings back a membership that was removed. */
export async function grantSuperadmin(db: Db, userId: ObjectId): Promise<void> {
  const now = new Date();
  await memberships(db).updateOne(
    { userId, organizationId: null, teamId: null },
    { $set: { roleId: await superadminRole(db), status: "active", deletedAt: null, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true },
  );
}

/** Refuses to remove the last one. */
export async function removeSuperadmin(db: Db, userId: ObjectId): Promise<void> {
  const own = { userId, organizationId: null, roleId: await superadminRole(db) };
  const now = new Date();
  await memberships(db).updateOne(own, { $set: { status: "deleted", deletedAt: now, updatedAt: now } });
  // Counted after the removal, so two people removing each other cannot leave nobody.
  if ((await superadminIds(db)).length === 0) {
    await grantSuperadmin(db, userId);
    throw new HttpError(409, "The last superadmin cannot be removed", "LAST_SUPERADMIN");
  }
  await db.collection<AssumedRoleDoc>("assumedRoles").deleteMany({ userId });
}

/** People who hold the role and can sign in. */
export async function superadminIds(db: Db): Promise<ObjectId[]> {
  const rows = await memberships(db).find({ organizationId: null, roleId: await superadminRole(db), ...activeMembershipClause() }).toArray();
  const users = await db.collection("users").find({ _id: { $in: rows.map((row) => row.userId) }, ...activeUserClause() }).toArray();
  return users.map((user) => user._id);
}
