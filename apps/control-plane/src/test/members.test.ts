import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/lib/auth";
import { getMongoDb } from "@/lib/db-config";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { exportAccount } from "@/lib/modules/account/export";
import { getUser } from "@/lib/modules/admin/users";
import { acceptInvite, createInvite, listInvites, replaceInvite, resendInvite } from "@/lib/modules/invite/service";
import { changeMembership, listMemberships } from "@/lib/modules/membership/service";
import { adminCookie, cookieFor, freshOrg, jsonRequest } from "@/test/helpers";

const base = "http://localhost/api";
type Org = { orgId: string; cookie: string; teamId: string };

const members = (cookie: string, org: string, query = "") => listMemberships(jsonRequest(`${base}/orgs/${org}/memberships${query}`, cookie, "GET"), org);
const invites = (cookie: string, org: string) => listInvites(jsonRequest(`${base}/orgs/${org}/invites`, cookie, "GET"), org);
const replace = (cookie: string, org: string, id: string) => replaceInvite(jsonRequest(`${base}/orgs/${org}/invites/${id}`, cookie, "POST"), org, id);
const person = (cookie: string, id: string) => getUser(jsonRequest(`${base}/admin/users/${id}`, cookie, "GET"), id);
const accept = (cookie: string, token: string) => acceptInvite(jsonRequest(`${base}/invites/accept`, cookie, "POST", { token }));
const tokenOf = (path: string) => new URL(`http://localhost${path}`).searchParams.get("token")!;
const idOf = async (email: string) => String((await (await getMongoDb()).collection("users").findOne({ email }))!._id);

async function invite(org: Org, role: string, teamId?: string) {
  const email = `${role}-${crypto.randomUUID()}@visitspan.test`;
  const response = await createInvite(jsonRequest(`${base}/orgs/${org.orgId}/invites`, org.cookie, "POST", { email, role, teamId }), org.orgId);
  const { invite: created } = await response.json();
  return { email, id: created.id as string, token: tokenOf(created.acceptPath) };
}

async function join(org: Org, role: string, teamId?: string) {
  const { email, token } = await invite(org, role, teamId);
  const cookie = await cookieFor(email, `The ${role}`);
  const { membership } = await (await accept(cookie, token)).json();
  return { email, cookie, id: membership.id as string };
}

const resend = (cookie: string, org: string, id: string) => resendInvite(jsonRequest(`${base}/orgs/${org}/invites/${id}/email`, cookie, "POST"), org, id);

/** Catches what would be sent. `answer` is the mail server's. */
function catchMail(answer = 200) {
  const mail: { to: string[]; subject: string; text: string }[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    mail.push(JSON.parse(String(init.body)));
    return Response.json({}, { status: answer });
  });
  vi.stubEnv("VISITSPAN_EMAIL_ENABLED", "true");
  vi.stubEnv("VISITSPAN_EMAIL_API_URL", "http://mail.test");
  vi.stubEnv("VISITSPAN_EMAIL_FROM", "test@visitspan.test");
  return mail;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetRateLimiter();
});

describe("members", () => {
  it("are listed with their names, roles and teams, in pages, without removed ones", async () => {
    const org = await freshOrg("listed");
    await freshOrg("elsewhere");
    const lead = await join(org, "team_admin", org.teamId);
    const gone = await join(org, "viewer");
    await changeMembership(jsonRequest(`${base}/orgs/${org.orgId}/memberships/${gone.id}`, org.cookie, "POST", { action: "delete" }), org.orgId, gone.id);
    const { items } = await (await members(org.cookie, org.orgId)).json();
    expect(items).toEqual([
      expect.objectContaining({ email: org.email, name: "listed", role: "org_admin", team: null, status: "active", suspended: false }),
      expect.objectContaining({ email: lead.email, name: "The team_admin", role: "team_admin", team: "General" }),
    ]);
    const first = await (await members(org.cookie, org.orgId, "?limit=1")).json();
    const second = await (await members(org.cookie, org.orgId, `?limit=1&cursor=${first.nextCursor}`)).json();
    expect([...first.items, ...second.items]).toEqual(items);
  });

  it("are hidden from people who do not manage them, and from other organizations", async () => {
    const org = await freshOrg("private");
    const other = await freshOrg("outside");
    const viewer = await join(org, "viewer");
    for (const cookie of [viewer.cookie, other.cookie]) {
      expect((await members(cookie, org.orgId)).status).toBe(403);
      expect((await invites(cookie, org.orgId)).status).toBe(403);
    }
  });
});

describe("invitations", () => {
  it("are listed without their link, with only the roles this person may give", async () => {
    const org = await freshOrg("pending");
    const lead = await join(org, "team_admin", org.teamId);
    const waiting = await invite(org, "reviewer");
    const text = await (await invites(org.cookie, org.orgId)).text();
    expect(JSON.parse(text).items).toEqual([expect.objectContaining({ id: waiting.id, email: waiting.email, role: "reviewer", team: null })]);
    expect(JSON.parse(text).roles).toContain("org_admin");
    expect(text).not.toContain(waiting.token);
    expect((await (await invites(lead.cookie, org.orgId)).json()).roles).toEqual(["team_admin", "team_member"]);
  });

  it("get a new link that works, while the old one stops", async () => {
    const org = await freshOrg("lost");
    const other = await freshOrg("stranger");
    const lead = await join(org, "team_admin", org.teamId);
    const waiting = await invite(org, "viewer");
    const rows = (await getMongoDb()).collection("invites");
    await rows.updateOne({ _id: new ObjectId(waiting.id) }, { $set: { expiresAt: new Date(Date.now() + 60_000) } });

    expect((await replace(lead.cookie, org.orgId, waiting.id)).status).toBe(403);
    expect((await replace(other.cookie, other.orgId, waiting.id)).status).toBe(404);
    const replaced = await replace(org.cookie, org.orgId, waiting.id);
    expect(replaced.status).toBe(200);
    const token = tokenOf((await replaced.json()).invite.acceptPath);
    expect(token).not.toBe(waiting.token);
    const row = await rows.findOne({ _id: new ObjectId(waiting.id) });
    expect(row!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    const cookie = await cookieFor(waiting.email);
    expect((await accept(cookie, waiting.token)).status).toBe(404);
    expect((await accept(cookie, token)).status).toBe(201);
    // Accepted, so there is nothing left to replace.
    expect((await replace(org.cookie, org.orgId, waiting.id)).status).toBe(404);
    const audit = await (await getMongoDb()).collection("auditLogs").findOne({ action: "invite.replace_link", resourceId: waiting.id });
    expect(audit).toMatchObject({ after: { email: waiting.email, role: "viewer" } });
    expect(JSON.stringify(audit)).not.toContain(token);
  });
});

describe("invitation emails", () => {
  const linkIn = (text: string) => new URL(/http\S+/.exec(text)![0]).searchParams.get("token");

  it("go out with a new invitation, and again on request with the same link", async () => {
    const org = await freshOrg("postal");
    const mail = catchMail();
    const waiting = await invite(org, "viewer");
    expect(mail).toMatchObject([{ to: [waiting.email], subject: "Join postal on Visitspan" }]);
    expect(linkIn(mail[0]!.text)).toBe(waiting.token);

    const rows = (await getMongoDb()).collection("invites");
    await rows.updateOne({ _id: new ObjectId(waiting.id) }, { $set: { expiresAt: new Date(Date.now() + 60_000) } });
    const again = await resend(org.cookie, org.orgId, waiting.id);
    expect(again.status).toBe(200);
    expect(await again.text()).not.toContain(waiting.token);
    expect(linkIn(mail[1]!.text)).toBe(waiting.token);
    expect((await rows.findOne({ _id: new ObjectId(waiting.id) }))!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    const audit = await (await getMongoDb()).collection("auditLogs").findOne({ action: "invite.resend", resourceId: waiting.id });
    expect(audit).toMatchObject({ after: { email: waiting.email, role: "viewer" } });
    expect(JSON.stringify(audit)).not.toContain(waiting.token);

    // A second click does not send a third email.
    expect((await resend(org.cookie, org.orgId, waiting.id)).status).toBe(429);
    expect(mail).toHaveLength(2);
  });

  it("are sent again only by someone who manages this organization's members, while the invitation is pending", async () => {
    const org = await freshOrg("careful");
    const other = await freshOrg("outsider");
    const lead = await join(org, "team_admin", org.teamId);
    const waiting = await invite(org, "viewer");
    const mail = catchMail();
    expect((await resend(lead.cookie, org.orgId, waiting.id)).status).toBe(403);
    expect((await resend(other.cookie, org.orgId, waiting.id)).status).toBe(403);
    expect((await resend(other.cookie, other.orgId, waiting.id)).status).toBe(404);
    await (await getMongoDb()).collection("invites").updateOne({ _id: new ObjectId(waiting.id) }, { $set: { acceptedAt: new Date() } });
    expect((await resend(org.cookie, org.orgId, waiting.id)).status).toBe(404);
    expect(mail).toEqual([]);
  });

  it("can fail or be off without losing the invitation", async () => {
    const org = await freshOrg("offline");
    const create = async (email: string) => {
      const response = await createInvite(jsonRequest(`${base}/orgs/${org.orgId}/invites`, org.cookie, "POST", { email, role: "viewer" }), org.orgId);
      expect(response.status).toBe(201);
      return (await response.json()).invite;
    };
    const off = await create("off@visitspan.test");
    expect(off).toMatchObject({ emailed: "off", acceptPath: expect.any(String) });
    expect((await resend(org.cookie, org.orgId, off.id)).status).toBe(409);
    expect((await (await invites(org.cookie, org.orgId)).json()).canEmail).toBe(false);

    catchMail(500);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await create("failed@visitspan.test");
    expect(failed).toMatchObject({ emailed: "failed", acceptPath: expect.any(String) });
    expect((await resend(org.cookie, org.orgId, failed.id)).status).toBe(502);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(tokenOf(failed.acceptPath));
    errors.mockRestore();
    expect((await (await invites(org.cookie, org.orgId)).json()).canEmail).toBe(true);
  });

  it("stop at the organization's daily limit", async () => {
    vi.stubEnv("RATE_LIMIT_PER_WINDOW", "600");
    const org = await freshOrg("eager");
    const mail = catchMail();
    let last = "";
    for (let index = 0; index < 51; index += 1) {
      const response = await createInvite(jsonRequest(`${base}/orgs/${org.orgId}/invites`, org.cookie, "POST", { email: `guest${index}@visitspan.test` }), org.orgId);
      const { invite: made } = await response.json();
      last = made.emailed;
      await (await getMongoDb()).collection("invites").deleteOne({ _id: new ObjectId(made.id as string) });
    }
    expect(last).toBe("limited");
    expect(mail).toHaveLength(50);
  });
});

describe("one user", () => {
  it("shows access, sign-ins and changes, only to a superadmin", async () => {
    const org = await freshOrg("person");
    const member = await join(org, "team_member", org.teamId);
    await changeMembership(jsonRequest(`${base}/orgs/${org.orgId}/memberships/${member.id}`, org.cookie, "POST", { action: "deactivate" }), org.orgId, member.id);
    const id = await idOf(member.email);
    expect((await person(org.cookie, id)).status).toBe(403);
    expect((await person("", id)).status).toBe(401);

    const signIn = await (await getAuth()).handler(new Request("http://localhost:4321/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:4321", "user-agent": "Hotel browser", "x-forwarded-for": "203.0.113.7" },
      body: JSON.stringify({ email: member.email, password: "password-123" }),
    }));
    expect(signIn.status).toBe(200);

    const admin = await adminCookie();
    const detail = await (await person(admin, id)).json();
    expect(detail.user).toMatchObject({ email: member.email, superadmin: false, suspendedAt: null });
    expect(detail.memberships).toEqual([{ organizationId: org.orgId, organization: "person", role: "team_member", team: "General", status: "deactivated" }]);
    // Setup and command-line sign-ins are left out, so only the browser's is here.
    expect(detail.signIns).toEqual([{ at: expect.any(String), ip: "203.0.113.7", userAgent: "Hotel browser" }]);
    expect(detail.sessions).toBeGreaterThan(0);
    expect(detail.about.map((item: { action: string }) => item.action)).toEqual(["membership.deactivate", "invite.accept"]);
    expect(detail.about[0]).toMatchObject({ by: org.email, organization: "person" });
    expect(detail.by.map((item: { action: string }) => item.action)).toEqual(["invite.accept"]);
    expect((await person(admin, String(new ObjectId()))).status).toBe(404);

    const mine = await (await exportAccount(jsonRequest(`${base}/account/export`, member.cookie, "GET"))).json();
    expect(mine.signIns).toEqual([expect.objectContaining({ ipAddress: "203.0.113.7", browser: "Hotel browser" })]);
  });
});
