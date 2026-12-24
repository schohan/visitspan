import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuth, resetAuth } from "@/lib/auth";
import { runBoot } from "@/lib/boot";
import { getMongoDb } from "@/lib/db-config";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { getTenant, listTenants, updateTenant } from "@/lib/modules/admin/tenants";
import { grantSuperadmin, removeSuperadmin, superadminIds } from "@/lib/modules/admin/superadmins";
import { changeUser, listUsers } from "@/lib/modules/admin/users";
import { hashApiKey } from "@/lib/modules/apikey/keys";
import { acceptInvite, createInvite, revokeInvite } from "@/lib/modules/invite/service";
import { changeMembership } from "@/lib/modules/membership/service";
import { createOrganization, currentProfile, getAccess } from "@/lib/modules/organization/service";
import { isSuperadminSession } from "@/lib/site/admin";
import { adminCookie, cookieFor, freshOrg, jsonRequest } from "@/test/helpers";

const base = "http://localhost/api";
const users = async () => (await getMongoDb()).collection("users");
const idOf = async (email: string) => String((await (await users()).findOne({ email }))!._id);

const tenant = (cookie: string, id: string) => getTenant(jsonRequest(`${base}/admin/orgs/${id}`, cookie, "GET"), id);
const patch = (cookie: string, id: string, body: unknown) => updateTenant(jsonRequest(`${base}/admin/orgs/${id}`, cookie, "PATCH", body), id);
const act = (cookie: string, id: string, action: string) => changeUser(jsonRequest(`${base}/admin/users/${id}`, cookie, "POST", { action }), id);
const member = (cookie: string, org: string, id: string, body: unknown) =>
  changeMembership(jsonRequest(`${base}/orgs/${org}/memberships/${id}`, cookie, "POST", body), org, id);

async function join(org: { orgId: string; cookie: string }, role: string) {
  const email = `${role}-${crypto.randomUUID()}@visitspan.test`;
  const cookie = await cookieFor(email, role);
  const created = await createInvite(jsonRequest(`${base}/orgs/${org.orgId}/invites`, org.cookie, "POST", { email, role }), org.orgId);
  const { invite } = await created.json();
  const token = new URL(`http://localhost${invite.acceptPath}`).searchParams.get("token");
  const { membership } = await (await acceptInvite(jsonRequest(`${base}/invites/accept`, cookie, "POST", { token }))).json();
  return { email, cookie, membershipId: membership.id as string };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetAuth();
  resetRateLimiter();
});

describe("first superadmin", () => {
  it("can sign in on a new database when email is on, without a verification email", async () => {
    const db = await getMongoDb();
    const role = await db.collection("roles").findOne({ name: "superadmin" });
    const original = await db.collection("memberships").findOne({ roleId: role!._id });
    await db.collection("memberships").deleteOne({ _id: original!._id });
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    vi.stubEnv("VISITSPAN_EMAIL_ENABLED", "true");
    vi.stubEnv("RESEND_API_KEY", "test-only");
    vi.stubEnv("VISITSPAN_EMAIL_FROM", "test@visitspan.test");
    vi.stubEnv("BOOTSTRAP_ADMIN_EMAIL", "First@Visitspan.test");
    vi.stubEnv("BOOTSTRAP_ADMIN_PASSWORD", "short");
    resetAuth();
    await expect(runBoot(db)).rejects.toThrow("BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters");

    vi.stubEnv("BOOTSTRAP_ADMIN_PASSWORD", "first-password");
    await runBoot(db);
    await runBoot(db);
    const body = { email: "first@visitspan.test", password: "first-password" };
    expect((await (await getAuth()).api.signInEmail({ body })).token).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    expect(await db.collection("memberships").countDocuments({ roleId: role!._id })).toBe(1);
    expect(await db.collection("auditLogs").countDocuments({ action: "system.bootstrap", resourceId: await idOf(body.email) })).toBe(1);

    // A removed membership comes back only while nobody else holds the role.
    await db.collection("memberships").updateOne({ roleId: role!._id }, { $set: { status: "deleted", deletedAt: new Date() } });
    await runBoot(db);
    expect(await db.collection("memberships").countDocuments({ roleId: role!._id, status: "active", deletedAt: null })).toBe(1);
    await db.collection("memberships").deleteMany({ roleId: role!._id });
    await db.collection("memberships").insertOne(original!);
  });
});

describe("platform access", () => {
  it("refuses everyone but a signed-in superadmin", async () => {
    const org = await freshOrg("guard");
    const calls = (cookie: string, extra?: HeadersInit) => [
      listTenants(jsonRequest(`${base}/admin/orgs`, cookie, "GET", undefined, extra)),
      getTenant(jsonRequest(`${base}/admin/orgs/${org.orgId}`, cookie, "GET", undefined, extra), org.orgId),
      updateTenant(jsonRequest(`${base}/admin/orgs/${org.orgId}`, cookie, "PATCH", { plan: "enterprise" }, extra), org.orgId),
      listUsers(jsonRequest(`${base}/admin/users`, cookie, "GET", undefined, extra)),
      changeUser(jsonRequest(`${base}/admin/users/${org.orgId}`, cookie, "POST", { action: "suspend" }, extra), org.orgId),
    ];
    for (const response of await Promise.all(calls(org.cookie))) expect(response.status).toBe(403);
    for (const response of await Promise.all(calls(""))) expect(response.status).toBe(401);

    // A key belongs to one organization, even when a superadmin made it.
    const raw = `vs_${crypto.randomUUID()}`;
    await (await getMongoDb()).collection("apiKeys").insertOne({
      organizationId: new ObjectId(org.orgId), hashedKey: hashApiKey(raw), permissions: ["org.view"],
      createdBy: new ObjectId(await idOf("admin@visitspan.test")), revokedAt: null, expiresAt: null,
    });
    for (const response of await Promise.all(calls("", { authorization: `Bearer ${raw}` }))) expect(response.status).toBe(403);
    const paid = await createOrganization(jsonRequest(`${base}/orgs`, "", "POST",
      { name: "Key", slug: `key-${crypto.randomUUID().slice(0, 8)}`, plan: "enterprise" }, { authorization: `Bearer ${raw}` }));
    expect(paid.status).toBe(403);
  });
});

describe("tenants", () => {
  it("finds tenants by literal text and status", async () => {
    const admin = await adminCookie();
    const org = await freshOrg(`Dot.${crypto.randomUUID().slice(0, 8)}`);
    const { name } = (await (await tenant(admin, org.orgId)).json()).organization;
    const find = async (query: Record<string, string>) =>
      (await (await listTenants(jsonRequest(`${base}/admin/orgs?${new URLSearchParams(query)}`, admin, "GET"))).json()).items;
    expect(await find({ q: name.toLowerCase() })).toEqual([expect.objectContaining({ id: org.orgId, seats: 1, maxSeats: 5 })]);
    expect(await find({ q: name.replace(".", "x") })).toEqual([]);
    expect(await find({ q: ".*" })).toEqual([]);
    expect(await find({ q: name, status: "suspended" })).toEqual([]);
  });

  it("shows members and pending invitations without the link, and revokes one", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("detail");
    const other = await freshOrg("other");
    const email = `pending-${crypto.randomUUID()}@visitspan.test`;
    const { invite } = await (await createInvite(jsonRequest(`${base}/orgs/${org.orgId}/invites`, admin, "POST", { email, role: "viewer" }), org.orgId)).json();
    const token = new URL(`http://localhost${invite.acceptPath}`).searchParams.get("token")!;
    const text = await (await tenant(admin, org.orgId)).text();
    const detail = JSON.parse(text);
    expect(detail.members).toEqual([expect.objectContaining({ email: org.email, role: "org_admin", status: "active" })]);
    expect(detail.invites).toEqual([expect.objectContaining({ id: invite.id, email, role: "viewer" })]);
    expect(detail.activity.map((row: { action: string }) => row.action)).toContain("invite.create");
    expect(text).not.toContain(token);

    const revoke = (cookie: string, orgId: string) => revokeInvite(jsonRequest(`${base}/orgs/${orgId}/invites/${invite.id}`, cookie, "DELETE"), orgId, invite.id);
    expect((await revoke(other.cookie, org.orgId)).status).toBe(403);
    expect((await revoke(other.cookie, other.orgId)).status).toBe(404);
    expect((await revoke(org.cookie, org.orgId)).status).toBe(200);
    expect((await (await tenant(admin, org.orgId)).json()).invites).toEqual([]);
  });

  it("changes the name and plan with its limits, all or nothing, and audits each", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("plan");
    expect((await patch(admin, org.orgId, { name: "Renamed", plan: "gold" })).status).toBe(400);
    expect((await patch(admin, org.orgId, {})).status).toBe(400);
    expect((await (await tenant(admin, org.orgId)).json()).organization.name).toBe("plan");
    expect((await patch(admin, org.orgId, { name: "Renamed", plan: "team" })).status).toBe(200);
    const detail = await (await tenant(admin, org.orgId)).json();
    expect(detail.organization).toMatchObject({ name: "Renamed", plan: "team", status: "active" });
    expect(detail.billing).toMatchObject({ limits: { maxSeats: 25, maxTeams: 10 }, managedByStripe: false });
    expect(detail.activity.map((row: { action: string }) => row.action)).toEqual(expect.arrayContaining(["org.update", "org.plan"]));

    const account = { organizationId: new ObjectId(org.orgId) };
    const billing = (await getMongoDb()).collection("billingAccounts");
    await billing.updateOne(account, { $set: { stripeSubscriptionId: "sub_1" } });
    const refused = await patch(admin, org.orgId, { plan: "free" });
    expect(refused.status).toBe(409);
    expect(await billing.findOne(account)).toMatchObject({ plan: "team" });
  });

  it("changes a member's role but keeps one administrator", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("roles");
    const analyst = await join(org, "analyst");
    const owner = (await (await tenant(admin, org.orgId)).json()).members.find((row: { email: string }) => row.email === org.email);

    const last = await member(admin, org.orgId, owner.id, { action: "role", role: "viewer" });
    expect(last.status).toBe(409);
    await expect(last.json()).resolves.toMatchObject({ code: "LAST_ORG_ADMIN" });
    for (const role of ["superadmin", "team_admin", "nobody"]) {
      expect((await member(admin, org.orgId, analyst.membershipId, { action: "role", role })).status, role).toBe(400);
    }
    expect((await member(analyst.cookie, org.orgId, analyst.membershipId, { action: "role", role: "org_admin" })).status).toBe(403);
    const promoted = await member(admin, org.orgId, analyst.membershipId, { action: "role", role: "org_admin" });
    expect((await promoted.json()).membership.role).toBe("org_admin");
    const audit = await (await getMongoDb()).collection("auditLogs").findOne({ action: "membership.role", resourceId: analyst.membershipId });
    expect(audit).toMatchObject({ before: { role: "analyst" }, after: { role: "org_admin" } });
    expect((await member(admin, org.orgId, owner.id, { action: "role", role: "viewer" })).status).toBe(200);
  });
});

describe("users", () => {
  it("lists people with their organization and role", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("people");
    const list = async (q: string) => (await (await listUsers(jsonRequest(`${base}/admin/users?${new URLSearchParams({ q })}`, admin, "GET"))).json()).items;
    expect(await list(org.email)).toEqual([expect.objectContaining({
      email: org.email, superadmin: false, suspendedAt: null,
      membership: { organizationId: org.orgId, organization: "people", role: "org_admin", status: "active" },
    })]);
    expect(await list("admin@visitspan.test")).toEqual([expect.objectContaining({ superadmin: true, membership: null })]);
  });

  it("suspends an account everywhere at once, and reactivates it", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("suspend");
    const id = await idOf(org.email);
    const raw = `vs_${crypto.randomUUID()}`;
    await (await getMongoDb()).collection("apiKeys").insertOne({
      organizationId: new ObjectId(org.orgId), hashedKey: hashApiKey(raw), permissions: ["org.view"], createdBy: new ObjectId(id), revokedAt: null, expiresAt: null,
    });
    const me = (cookie: string, extra?: HeadersInit) => currentProfile(jsonRequest(`${base}/me`, cookie, "GET", undefined, extra));
    const key = { authorization: `Bearer ${raw}` };
    const signIn = async () => (await getAuth()).api.signInEmail({ body: { email: org.email, password: "password-123" }, asResponse: true });
    expect((await me("", key)).status).toBe(200);

    expect((await act(admin, id, "suspend")).status).toBe(200);
    expect((await me(org.cookie)).status).toBe(401);
    expect((await me("", key)).status).toBe(401);
    const refused = await signIn();
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({ code: "ACCOUNT_SUSPENDED" });
    const profile = await (await users()).findOne({ email: org.email });
    expect(await (await getMongoDb()).collection("session").countDocuments({ userId: new ObjectId(String(profile!.authUserId)) })).toBe(0);
    expect((await act(admin, id, "reset_password")).status).toBe(409);

    expect((await act(admin, id, "reactivate")).status).toBe(200);
    expect((await signIn()).status).toBe(200);
    const actions = await (await getMongoDb()).collection("auditLogs").find({ resourceId: id }).sort({ _id: 1 }).map((row) => row.action).toArray();
    expect(actions).toEqual(["user.suspend", "user.reactivate"]);
  });

  it("signs a person out without suspending them", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("signout");
    expect((await act(admin, await idOf(org.email), "sign_out")).status).toBe(200);
    expect((await currentProfile(jsonRequest(`${base}/me`, org.cookie, "GET"))).status).toBe(401);
    expect((await currentProfile(jsonRequest(`${base}/me`, await cookieFor(org.email), "GET"))).status).toBe(200);
  });

  it("never suspends a superadmin, and rejects unknown people and actions", async () => {
    const admin = await adminCookie();
    const id = await idOf("admin@visitspan.test");
    expect((await act(admin, id, "suspend")).status).toBe(409);
    expect((await act(admin, id, "delete")).status).toBe(400);
    expect((await act(admin, String(new ObjectId()), "suspend")).status).toBe(404);
    const authUser = await (await getMongoDb()).collection("user").findOne({ email: "admin@visitspan.test" });
    expect(await isSuperadminSession({ id: String(authUser!._id), email: "admin@visitspan.test" } as never)).toBe(true);
  });

  it("makes and removes superadmins, but always keeps one", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("promote");
    const id = await idOf(org.email);
    const first = await idOf("admin@visitspan.test");
    expect((await act(org.cookie, id, "add_superadmin")).status).toBe(403);
    const last = await act(admin, first, "remove_superadmin");
    await expect(last.json()).resolves.toMatchObject({ code: "LAST_SUPERADMIN" });
    expect((await act(admin, id, "remove_superadmin")).status).toBe(409);

    expect((await (await act(admin, id, "add_superadmin")).json()).user).toMatchObject({ superadmin: true });
    expect((await listUsers(jsonRequest(`${base}/admin/users`, org.cookie, "GET"))).status).toBe(200);
    // Their own organization still works as it did.
    const own = await getAccess(jsonRequest(`${base}/orgs/${org.orgId}`, org.cookie, "GET"), org.orgId);
    expect((await own.json()).permissions).toContain("billing.manage");

    // Two people removing each other at once cannot leave nobody.
    await Promise.all([act(admin, id, "remove_superadmin"), act(org.cookie, first, "remove_superadmin")]);
    const db = await getMongoDb();
    const left = await superadminIds(db);
    expect(left.length).toBeGreaterThan(0);
    await grantSuperadmin(db, new ObjectId(first));
    await removeSuperadmin(db, new ObjectId(id));
    expect((await listUsers(jsonRequest(`${base}/admin/users`, org.cookie, "GET"))).status).toBe(403);
    const actions = await db.collection("auditLogs").find({ resourceId: id }).sort({ _id: 1 }).map((row) => row.action).toArray();
    expect(actions[0]).toBe("user.superadmin_add");

    await act(admin, id, "suspend");
    expect((await act(admin, id, "add_superadmin")).status).toBe(409);
  });

  it("emails a reset link when email is on", async () => {
    const org = await freshOrg("reset");
    const admin = await adminCookie();
    const id = await idOf(org.email);
    expect((await act(admin, id, "reset_password")).status).toBe(409);
    const mail: { to: string[]; subject: string }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      mail.push(JSON.parse(String(init.body)));
      return Response.json({ id: "accepted" });
    });
    vi.stubEnv("VISITSPAN_EMAIL_ENABLED", "true");
    vi.stubEnv("RESEND_API_KEY", "test-only");
    vi.stubEnv("VISITSPAN_EMAIL_FROM", "test@visitspan.test");
    resetAuth();
    expect((await act(admin, id, "reset_password")).status).toBe(200);
    await vi.waitFor(() => expect(mail).toEqual([expect.objectContaining({ to: [org.email], subject: "Reset your Visitspan password" })]));
  });
});
