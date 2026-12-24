import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it } from "vitest";
import { getAuth } from "@/lib/auth";
import { getMongoDb } from "@/lib/db-config";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { assumeRole, exitRole } from "@/lib/modules/admin/assume";
import { getTenant, updateTenant } from "@/lib/modules/admin/tenants";
import { hashApiKey } from "@/lib/modules/apikey/keys";
import { createApiKey } from "@/lib/modules/apikey/service";
import { createInvite } from "@/lib/modules/invite/service";
import { manageConnections } from "@/lib/modules/premises/connections";
import { currentProfile, getAccess, updateOrganization } from "@/lib/modules/organization/service";
import { listTeams } from "@/lib/modules/team/service";
import { navigationFor } from "@/lib/navigation/server";
import { ASSIGNABLE_ROLES, ROLE_PERMISSIONS } from "@/lib/types";
import { actingCookie, adminCookie, freshOrg, jsonRequest } from "@/test/helpers";

const base = "http://localhost/api";
const access = (cookie: string, org: string, extra?: HeadersInit) => getAccess(jsonRequest(`${base}/orgs/${org}`, cookie, "GET", undefined, extra), org);
const rename = (cookie: string, org: string, name: string) => updateOrganization(jsonRequest(`${base}/orgs/${org}`, cookie, "PATCH", { name }), org);
const assume = (cookie: string, body: unknown, extra?: HeadersInit) => assumeRole(jsonRequest(`${base}/admin/role`, cookie, "POST", body, extra));
const exit = (cookie: string) => exitRole(jsonRequest(`${base}/admin/role`, cookie, "DELETE"));
const code = async (response: Response) => (await response.json()).code;
const audits = async (org: string) => (await getMongoDb()).collection("auditLogs").find({ organizationId: new ObjectId(org) }).sort({ _id: 1 }).toArray();

afterEach(() => resetRateLimiter());

describe("assuming a role", () => {
  it("is needed before a superadmin can open a tenant", async () => {
    const org = await freshOrg("closed");
    const admin = await adminCookie();
    expect(await code(await access(admin, org.orgId))).toBe("ROLE_REQUIRED");
    expect(await code(await listTeams(jsonRequest(`${base}/orgs/${org.orgId}/teams`, admin, "GET"), org.orgId))).toBe("ROLE_REQUIRED");
    // The tenant page still manages who gets in, with any role.
    const invite = await createInvite(jsonRequest(`${base}/orgs/${org.orgId}/invites`, admin, "POST", { email: "new@visitspan.test", role: "org_admin" }), org.orgId);
    expect(invite.status).toBe(201);
  });

  it("gives exactly that role's permissions, only in that tenant", async () => {
    const org = await freshOrg("exact");
    const other = await freshOrg("untouched");
    for (const role of ASSIGNABLE_ROLES.filter((item) => ROLE_PERMISSIONS[item].includes("org.view"))) {
      const cookie = await actingCookie(org.orgId, role);
      expect((await (await access(cookie, org.orgId)).json()).permissions, role).toEqual([...ROLE_PERMISSIONS[role]].sort());
      resetRateLimiter();
    }
    const reviewer = await actingCookie(org.orgId, "reviewer");
    expect(await code(await rename(reviewer, org.orgId, "No"))).toBe("INSUFFICIENT_PERMISSION");
    const invite = await createInvite(jsonRequest(`${base}/orgs/${org.orgId}/invites`, reviewer, "POST", { email: "x@visitspan.test" }), org.orgId);
    expect(await code(invite)).toBe("INSUFFICIENT_PERMISSION");
    expect(await code(await access(reviewer, other.orgId))).toBe("ROLE_REQUIRED");
  });

  it("belongs to one sign-in, and ends on exit, sign-out or after an hour", async () => {
    const org = await freshOrg("ends");
    const elsewhere = await adminCookie();
    const cookie = await actingCookie(org.orgId, "org_admin");
    expect((await access(cookie, org.orgId)).status).toBe(200);
    expect((await access(elsewhere, org.orgId)).status).toBe(403);

    expect((await exit(cookie)).status).toBe(204);
    expect((await access(cookie, org.orgId)).status).toBe(403);
    expect((await exit(cookie)).status).toBe(204);

    const second = await actingCookie(org.orgId, "viewer");
    const rows = (await getMongoDb()).collection("assumedRoles");
    const row = await rows.findOne({ organizationId: new ObjectId(org.orgId) });
    expect(row!.expiresAt.getTime() - row!.startedAt.getTime()).toBe(3_600_000);
    await rows.updateOne({ _id: row!._id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    expect(await code(await access(second, org.orgId))).toBe("ROLE_REQUIRED");

    const third = await actingCookie(org.orgId, "viewer");
    await (await getAuth()).api.signOut({ headers: new Headers({ cookie: third }) });
    expect((await access(third, org.orgId)).status).toBe(401);
  });

  it("records the visit, its reason and each change under the superadmin's name", async () => {
    const org = await freshOrg("recorded");
    const cookie = await actingCookie(org.orgId, "org_admin", "Ticket 12");
    expect((await rename(cookie, org.orgId, "Renamed")).status).toBe(200);
    await exit(cookie);
    const admin = await (await getMongoDb()).collection("users").findOne({ email: "admin@visitspan.test" });
    const actor = { userId: String(admin!._id), type: "user", assumedRole: "org_admin" };
    expect((await audits(org.orgId)).slice(-3)).toEqual([
      expect.objectContaining({ action: "role.assume", actor, after: expect.objectContaining({ reason: "Ticket 12" }) }),
      expect.objectContaining({ action: "org.update", actor }),
      expect.objectContaining({ action: "role.exit", actor }),
    ]);
    // The tenant's own people are recorded as before.
    await rename(org.cookie, org.orgId, "Again");
    expect((await audits(org.orgId)).at(-1)!.actor).not.toHaveProperty("assumedRole");
    const detail = await (await getTenant(jsonRequest(`${base}/admin/orgs/${org.orgId}`, cookie, "GET"), org.orgId)).json();
    expect(detail.assumedRole).toBeNull();
    expect(detail.activity).toContainEqual(expect.objectContaining({ action: "org.update", by: "admin@visitspan.test", assumedRole: "org_admin" }));
  });

  it("replaces the last role, and records that it ended", async () => {
    const first = await freshOrg("first");
    const second = await freshOrg("second");
    const cookie = await actingCookie(first.orgId, "viewer");
    expect((await assume(cookie, { organizationId: second.orgId, role: "analyst", reason: "Next" })).status).toBe(200);
    expect((await access(cookie, first.orgId)).status).toBe(403);
    expect((await access(cookie, second.orgId)).status).toBe(200);
    expect((await audits(first.orgId)).at(-1)).toMatchObject({ action: "role.exit", actor: { assumedRole: "viewer" } });
  });

  it("cannot leave behind a key or a connection", async () => {
    const org = await freshOrg("keys");
    const cookie = await actingCookie(org.orgId, "org_admin");
    const key = await createApiKey(jsonRequest(`${base}/orgs/${org.orgId}/api-keys`, cookie, "POST", { name: "Left", permissions: ["org.view"] }), org.orgId);
    expect(await code(key)).toBe("NOT_WHILE_ACTING");
    const connection = await manageConnections(jsonRequest(`${base}/orgs/${org.orgId}/connections`, cookie, "POST", { cameraId: String(new ObjectId()) }), org.orgId);
    expect(await code(connection)).toBe("NOT_WHILE_ACTING");
  });

  it("leaves keys a superadmin made earlier working", async () => {
    const org = await freshOrg("oldkey");
    const db = await getMongoDb();
    const admin = await db.collection("users").findOne({ email: "admin@visitspan.test" });
    const raw = `vs_${crypto.randomUUID()}`;
    await db.collection("apiKeys").insertOne({
      organizationId: new ObjectId(org.orgId), hashedKey: hashApiKey(raw), permissions: ["org.view"], createdBy: admin!._id, revokedAt: null, expiresAt: null,
    });
    const key = { authorization: `Bearer ${raw}` };
    expect((await access("", org.orgId, key)).status).toBe(200);
    expect((await assume("", { organizationId: org.orgId, role: "viewer", reason: "Key" }, key)).status).toBe(403);
  });

  it("is only for superadmins, active tenants, known roles and a given reason", async () => {
    const org = await freshOrg("rules");
    const admin = await adminCookie();
    const good = { organizationId: org.orgId, role: "viewer", reason: "Check" };
    expect((await assume("", good)).status).toBe(401);
    expect((await assume(org.cookie, good)).status).toBe(403);
    expect((await exit(org.cookie)).status).toBe(403);
    for (const bad of [{ role: "superadmin" }, { role: "nobody" }, { reason: " " }, { reason: "x".repeat(201) }, { organizationId: "nope" }]) {
      expect((await assume(admin, { ...good, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await assume(admin, { ...good, organizationId: String(new ObjectId()) })).status).toBe(404);
    await updateTenant(jsonRequest(`${base}/admin/orgs/${org.orgId}`, admin, "PATCH", { status: "suspended" }), org.orgId);
    expect((await assume(admin, good)).status).toBe(409);
  });

  it("shows in the profile and the navigation", async () => {
    const org = await freshOrg("banner");
    const cookie = await actingCookie(org.orgId, "analyst");
    expect((await (await currentProfile(jsonRequest(`${base}/me`, cookie, "GET"))).json()).actingIn).toBe(org.orgId);
    const session = await (await getAuth()).api.getSession({ headers: new Headers({ cookie }) });
    const navigation = await navigationFor(session!.user, null, session!.session.id);
    expect(navigation).toMatchObject({ org: org.orgId, orgName: "banner", superadmin: true, acting: { org: org.orgId, role: "analyst" } });
    expect([...navigation.permissions].sort()).toEqual([...ROLE_PERMISSIONS.analyst].sort());
  });
});
