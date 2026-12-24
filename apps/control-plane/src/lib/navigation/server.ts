import type { ObjectId } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { isSuperadmin, permissionSet } from "@/lib/middleware/tenant";
import { PERMISSIONS, activeMembershipClause, activeUserClause, type MembershipDoc, type OrganizationDoc, type UserDoc } from "@/lib/types";
import { parseObjectId } from "@/lib/validate";
import type { Navigation } from "./shell.svelte";

/** Only decides which links to draw. Every page and route checks access again. */
export async function navigationFor(user: { id: string; email: string } | null, asked: string | null): Promise<Navigation> {
  const nothing: Navigation = { org: "", orgName: "", permissions: [], superadmin: false };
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
  const wanted = parseObjectId(asked ?? "");
  const allowed = (id: ObjectId) => superadmin || own.some((item) => item.organizationId?.equals(id));
  const orgId = wanted && allowed(wanted) ? wanted : own[0]?.organizationId ?? null;
  const org = orgId && await db.collection<OrganizationDoc>("organizations").findOne({ _id: orgId, organizationId: orgId });
  // A superadmin without an organization of their own still opens the workspace, on the first one.
  if (!org) return { ...nothing, superadmin, permissions: superadmin ? [...PERMISSIONS] : [] };
  const held = await permissionSet(db, { type: "user", userId: row._id, email: row.email }, org._id);
  // The workspace gives people without org.view the same short list. See loadAccess in Workspace.svelte.
  const permissions = held.has("org.view") ? [...held] : [...held].filter((key) => key === "analytics.view");
  return { org: org._id.toHexString(), orgName: org.name, permissions, superadmin };
}
