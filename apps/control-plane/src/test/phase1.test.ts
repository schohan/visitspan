import { describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { acceptInvite, createInvite } from "@/lib/modules/invite/service";
import { changeMembership } from "@/lib/modules/membership/service";
import { createOrganization } from "@/lib/modules/organization/service";
import { updateOrganizationStatus } from "@/lib/modules/organization/service";
import { createTeam, listTeams, updateTeam } from "@/lib/modules/team/service";
import { adminCookie, cookieFor, freshOrg, jsonRequest } from "@/test/helpers";

describe("phase 1 tenant lifecycle", () => {
  it("rejects a duplicate slug", async () => {
    const org = await freshOrg("slug");
    const db = await getMongoDb();
    const audit = await db.collection("auditLogs").findOne({ action: "org.create", resourceId: org.orgId });
    expect(audit?.actor.type).toBe("user");
    expect(audit?.organizationId?.toString()).toBe(org.orgId);
    expect(typeof audit?.metadata.correlationId).toBe("string");
    const other = await cookieFor(`other-${crypto.randomUUID()}@visitspan.test`);
    const response = await createOrganization(
      jsonRequest("http://localhost/api/orgs", other, "POST", { name: "Again", slug: org.slug }),
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "SLUG_TAKEN" });
  });

  it("lets an invited member list teams and hides the other organization", async () => {
    const home = await freshOrg("home");
    const other = await freshOrg("other");
    const email = `member-${crypto.randomUUID()}@visitspan.test`;
    await cookieFor(email, "Member");
    const invited = await createInvite(
      jsonRequest(`http://localhost/api/orgs/${home.orgId}/invites`, home.cookie, "POST", {
        email,
        role: "org_member",
      }),
      home.orgId,
    );
    expect(invited.status).toBe(201);
    const inviteBody = await invited.json();
    const token = new URL(`http://localhost${inviteBody.invite.acceptPath}`).searchParams.get("token");
    const memberCookie = await cookieFor(email, "Member");
    const accepted = await acceptInvite(
      jsonRequest("http://localhost/api/invites/accept", memberCookie, "POST", { token }),
    );
    expect(accepted.status).toBe(201);

    const listed = await listTeams(
      jsonRequest(`http://localhost/api/orgs/${home.orgId}/teams`, memberCookie, "GET"),
      home.orgId,
    );
    expect(listed.status).toBe(200);
    const teams = await listed.json();
    expect(teams.items).toEqual([expect.objectContaining({ id: home.teamId })]);

    const cross = await listTeams(
      jsonRequest(`http://localhost/api/orgs/${other.orgId}/teams`, memberCookie, "GET"),
      other.orgId,
    );
    expect(cross.status).toBe(403);
    await expect(cross.json()).resolves.toMatchObject({ code: "NO_ORG_MEMBERSHIP" });

    const hiddenWrite = await updateTeam(
      jsonRequest(`http://localhost/api/orgs/${home.orgId}/teams/${other.teamId}`, home.cookie, "PATCH", {
        name: "Stolen",
      }),
      home.orgId,
      other.teamId,
    );
    expect(hiddenWrite.status).toBe(404);
    const foreignWrite = await updateTeam(
      jsonRequest(`http://localhost/api/orgs/${other.orgId}/teams/${other.teamId}`, memberCookie, "PATCH", {
        name: "Stolen",
      }),
      other.orgId,
      other.teamId,
    );
    expect(foreignWrite.status).toBe(403);
    const db = await getMongoDb();
    const untouched = await db.collection("teams").findOne({ organizationId: { $exists: true }, name: "Stolen" });
    expect(untouched).toBeNull();
  });

  it("rejects an expired invite and a reused invite", async () => {
    const org = await freshOrg("invite");
    const email = `guest-${crypto.randomUUID()}@visitspan.test`;
    const cookie = await cookieFor(email, "Guest");
    const created = await createInvite(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/invites`, org.cookie, "POST", { email, role: "viewer" }),
      org.orgId,
    );
    const body = await created.json();
    const token = new URL(`http://localhost${body.invite.acceptPath}`).searchParams.get("token");
    const db = await getMongoDb();
    await db.collection("invites").updateOne({ token }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await acceptInvite(jsonRequest("http://localhost/api/invites/accept", cookie, "POST", { token }));
    expect(expired.status).toBe(400);
    await expect(expired.json()).resolves.toMatchObject({ code: "INVITE_EXPIRED" });

    const email2 = `guest2-${crypto.randomUUID()}@visitspan.test`;
    const cookie2 = await cookieFor(email2, "Guest Two");
    const second = await createInvite(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/invites`, org.cookie, "POST", { email: email2, role: "viewer" }),
      org.orgId,
    );
    const secondBody = await second.json();
    const token2 = new URL(`http://localhost${secondBody.invite.acceptPath}`).searchParams.get("token");
    const firstUse = await acceptInvite(jsonRequest("http://localhost/api/invites/accept", cookie2, "POST", { token: token2 }));
    expect(firstUse.status).toBe(201);
    const reuse = await acceptInvite(jsonRequest("http://localhost/api/invites/accept", cookie2, "POST", { token: token2 }));
    expect(reuse.status).toBe(400);
    await expect(reuse.json()).resolves.toMatchObject({ code: "INVITE_USED" });
  });

  it("removes access when a membership is deactivated", async () => {
    const org = await freshOrg("access");
    const email = `person-${crypto.randomUUID()}@visitspan.test`;
    const cookie = await cookieFor(email, "Person");
    const created = await createInvite(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/invites`, org.cookie, "POST", { email, role: "org_member" }),
      org.orgId,
    );
    const body = await created.json();
    const token = new URL(`http://localhost${body.invite.acceptPath}`).searchParams.get("token");
    const accepted = await acceptInvite(jsonRequest("http://localhost/api/invites/accept", cookie, "POST", { token }));
    const membership = await accepted.json();
    const changed = await changeMembership(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/memberships/${membership.membership.id}`, org.cookie, "POST", {
        action: "deactivate",
      }),
      org.orgId,
      membership.membership.id,
    );
    expect(changed.status).toBe(200);
    const listed = await listTeams(jsonRequest(`http://localhost/api/orgs/${org.orgId}/teams`, cookie, "GET"), org.orgId);
    expect(listed.status).toBe(403);
  });

  it("stops a second organization for the same user and a suspended tenant route", async () => {
    const org = await freshOrg("single");
    const again = await createOrganization(
      jsonRequest("http://localhost/api/orgs", org.cookie, "POST", { name: "Second", slug: `second-${crypto.randomUUID().slice(0, 8)}` }),
    );
    expect(again.status).toBe(409);
    await expect(again.json()).resolves.toMatchObject({ code: "ONE_ORG_ONLY" });

    const admin = await adminCookie();
    const suspended = await updateOrganizationStatus(
      jsonRequest(`http://localhost/api/admin/orgs/${org.orgId}`, admin, "PATCH", { status: "suspended" }),
      org.orgId,
    );
    expect(suspended.status).toBe(200);
    const listed = await listTeams(jsonRequest(`http://localhost/api/orgs/${org.orgId}/teams`, org.cookie, "GET"), org.orgId);
    expect(listed.status).toBe(403);
    await expect(listed.json()).resolves.toMatchObject({ code: "ORG_UNAVAILABLE" });
  });

  it("enforces the team limit", async () => {
    const org = await freshOrg("teams");
    const db = await getMongoDb();
    const { ObjectId } = await import("mongodb");
    await db.collection("billingAccounts").updateOne(
      { organizationId: new ObjectId(org.orgId) },
      { $set: { "limits.maxTeams": 1 } },
    );
    const response = await createTeam(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/teams`, org.cookie, "POST", { name: "Overflow" }),
      org.orgId,
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "TEAM_LIMIT" });
  });
});
