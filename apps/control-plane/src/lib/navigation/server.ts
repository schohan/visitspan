import type { ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { accessIn, assumedRole, isSuperadmin } from "@/lib/middleware/tenant";
import { activeMembershipClause, activeUserClause, type MembershipDoc, type OrganizationDoc, type UserDoc } from "@/lib/types";
import { parseObjectId } from "@/lib/validate";
import type { Navigation } from "./shell.svelte";

/** Only decides which links to draw. Every page and route checks access again. */
export async function navigationFor(user: { id: string; email: string } | null, asked: string | null, sessionId: string): Promise<Navigation> {
  const nothing: Navigation = { org: "", orgName: "", permissions: [], superadmin: false, acting: null };
  if (!user) return nothing;
  const db = await getMongoDb();
  const row = await db.collection<UserDoc>("users").findOne({
    $or: [{ authUserId: user.id }, { email: user.email.toLowerCase() }],
    ...activeUserClause(),
  });
  if (!row) return nothing;
  const superadmin = await isSuperadmin(db, row._id);
  const own = await db.collection<MembershipDoc>("memberships")
    .find({ userId: row._id, organizationId: { $type: "objectId" }, ...activeMembershipClause() })
    .toArray();
  const organization = (id: ObjectId) => db.collection<OrganizationDoc>("organizations").findOne({ _id: id, organizationId: id });
  const assumed = superadmin ? await assumedRole(db, { userId: row._id, sessionId }) : null;
  const actingIn = assumed && await organization(assumed.organizationId);
  const acting = actingIn
    ? { org: actingIn._id.toHexString(), orgName: actingIn.name, role: assumed.role, expiresAt: assumed.expiresAt.toISOString() }
    : null;

  const open = [...(actingIn ? [actingIn._id] : []), ...own.flatMap((item) => item.organizationId ?? [])];
  const wanted = parseObjectId(asked ?? "");
  // A superadmin who asks for an organization they have no role in is offered one there, so show no other.
  const orgId = wanted && superadmin ? open.find((id) => id.equals(wanted)) : open.find((id) => wanted && id.equals(wanted)) ?? open[0];
  const org = orgId && await organization(orgId);
  if (!org) return { ...nothing, superadmin, acting };
  const { permissions: held } = await accessIn(db, { type: "user", userId: row._id, email: row.email, sessionId }, org._id);
  // The workspace gives people without org.view the same short list. See loadAccess in Workspace.svelte.
  const permissions = held.has("org.view") ? [...held] : [...held].filter((key) => key === "analytics.view");
  return { org: org._id.toHexString(), orgName: org.name, permissions, superadmin, acting };
}
