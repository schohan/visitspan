import type { Db } from "mongodb";
import { iso, type AuditDoc, type OrganizationDoc, type UserDoc } from "@/lib/types";
import { parseObjectId } from "@/lib/validate";

/** Audit entries as the platform pages list them. Leaves out what changed, which can hold personal data. */
export async function describeActivity(db: Db, rows: AuditDoc[]) {
  const [users, organizations] = await Promise.all([
    db.collection<UserDoc>("users").find({ _id: { $in: rows.flatMap((row) => parseObjectId(row.actor.userId) ?? []) } }).toArray(),
    db.collection<OrganizationDoc>("organizations").find({ _id: { $in: rows.flatMap((row) => row.organizationId ?? []) } }).toArray(),
  ]);
  return rows.map((row) => ({
    at: iso(row.timestamp),
    action: row.action,
    by: row.actor.type === "system" ? "System" : users.find((user) => user._id.toHexString() === row.actor.userId)?.email ?? "Unknown",
    assumedRole: row.actor.assumedRole ?? null,
    organization: organizations.find((org) => row.organizationId?.equals(org._id))?.name ?? null,
  }));
}
