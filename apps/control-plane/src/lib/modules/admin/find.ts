import type { Db, ObjectId, WithId } from "mongodb";
import { HttpError } from "@/lib/errors";
import type { OrganizationDoc, UserDoc } from "@/lib/types";
import { requireObjectId, searchPattern } from "@/lib/validate";

const MAX_MATCHES = 100;

export async function findTenant(db: Db, orgIdParam: string): Promise<OrganizationDoc> {
  const orgId = requireObjectId(orgIdParam);
  const org = await db.collection<OrganizationDoc>("organizations").findOne({ _id: orgId, organizationId: orgId });
  if (!org) throw new HttpError(404, "Organization not found", "ORG_NOT_FOUND");
  return org;
}

/** An exact organization ID means that tenant alone. Anything else matches part of a name or ID. */
export async function findTenants(db: Db, text: string): Promise<ObjectId[]> {
  const organizations = db.collection<OrganizationDoc>("organizations");
  const exact = await organizations.findOne({ slug: text.toLowerCase() });
  if (exact) return [exact._id];
  const pattern = searchPattern(text)!;
  const found = await organizations.find({ $or: [{ name: pattern }, { slug: pattern }] }).limit(MAX_MATCHES + 1).toArray();
  return narrow(found, "tenants").map((item) => item._id);
}

/** A complete email means that person alone. Anything else matches part of a name or email. */
export async function findPeople(db: Db, text: string): Promise<WithId<UserDoc>[]> {
  const users = db.collection<UserDoc>("users");
  const exact = await users.findOne({ email: text.toLowerCase() });
  if (exact) return [exact];
  const pattern = searchPattern(text)!;
  return narrow(await users.find({ $or: [{ name: pattern }, { email: pattern }] }).limit(MAX_MATCHES + 1).toArray(), "people");
}

function narrow<T>(found: T[], what: string): T[] {
  if (found.length > MAX_MATCHES) throw new HttpError(400, `More than ${MAX_MATCHES} ${what} match. Type more of the name.`, "TOO_MANY_MATCHES");
  return found;
}

export function dateArg(value: string, field: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `${field} is not a date`, "VALIDATION_ERROR");
  return date;
}
