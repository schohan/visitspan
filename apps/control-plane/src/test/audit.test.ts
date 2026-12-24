import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { listAudit } from "@/lib/modules/admin/audit";
import { changeUser } from "@/lib/modules/admin/users";
import { updateOrganization } from "@/lib/modules/organization/service";
import { adminCookie, freshOrg, jsonRequest } from "@/test/helpers";

const base = "http://localhost/api";
const read = (cookie: string, query: Record<string, string> = {}) => listAudit(jsonRequest(`${base}/admin/audit?${new URLSearchParams(query)}`, cookie, "GET"));
const search = async (query: Record<string, string>) => (await read(await adminCookie(), query)).json();
const actionsOf = (page: { items: { action: string }[] }) => page.items.map((item) => item.action);

/** An entry written directly, for cases the services make hard to time. */
async function entry(organizationId: string, more: object) {
  await (await getMongoDb()).collection("auditLogs").insertOne({
    organizationId: new ObjectId(organizationId), actor: { userId: "retention", type: "system" }, action: "test.entry",
    resourceType: "videoFile", resourceId: "x", before: null, after: null,
    metadata: { ip: "", userAgent: "", correlationId: "" }, timestamp: new Date(), ...more,
  });
}

afterEach(() => resetRateLimiter());

describe("audit search", () => {
  it("is only for superadmins", async () => {
    const org = await freshOrg("curious");
    expect((await read("")).status).toBe(401);
    expect((await read(org.cookie)).status).toBe(403);
  });

  it("finds one tenant's entries by name or ID, and shows what changed", async () => {
    const org = await freshOrg("quiet-harbor");
    await freshOrg("loud-harbor");
    const renamed = await updateOrganization(jsonRequest(`${base}/orgs/${org.orgId}`, org.cookie, "PATCH", { name: "Calm Harbor" }), org.orgId);
    expect(renamed.status).toBe(200);
    for (const tenant of ["calm har", org.slug]) {
      const page = await search({ tenant });
      expect(actionsOf(page)).toEqual(["org.update", "org.create"]);
      expect(page.items[0]).toMatchObject({
        organization: "Calm Harbor", by: org.email, valuesHidden: false,
        changes: [{ field: "name", before: "quiet-harbor", after: "Calm Harbor" }],
      });
    }
    // Typed text is not a pattern, and no match means no entries rather than all of them.
    expect((await search({ tenant: ".*" })).items).toEqual([]);
  });

  it("finds what a person did and what was done to them", async () => {
    const org = await freshOrg("subject");
    const id = String((await (await getMongoDb()).collection("users").findOne({ email: org.email }))!._id);
    await changeUser(jsonRequest(`${base}/admin/users/${id}`, await adminCookie(), "POST", { action: "suspend" }), id);
    const page = await search({ person: org.email });
    expect(actionsOf(page)).toEqual(["user.suspend", "org.create"]);
    expect(page.items[0]).toMatchObject({ about: org.email, by: "admin@visitspan.test", organization: null });
    expect(page.items[0].changes).toEqual([{ field: "suspendedAt", before: null, after: expect.any(String) }]);
    expect(actionsOf(await search({ person: org.email, action: "user.suspend" }))).toEqual(["user.suspend"]);
    expect(page.actions).toEqual(expect.arrayContaining(["org.create", "user.suspend"]));
    expect((await search({ person: "nobody-at-all" })).items).toEqual([]);
  });

  it("names the fields of workspace data without their values", async () => {
    const org = await freshOrg("private");
    await entry(org.orgId, { action: "person.update", resourceType: "person", before: { displayName: "Old Guest" }, after: { displayName: "Rowan Guest", metadata: { room: "Suite 12" } } });
    const text = await (await read(await adminCookie(), { tenant: org.slug, action: "person.update" })).text();
    expect(JSON.parse(text).items[0]).toMatchObject({ valuesHidden: true, changes: [
      { field: "displayName", before: null, after: null }, { field: "metadata", before: null, after: null },
    ] });
    expect(text).not.toMatch(/Guest|Suite|room/);
  });

  it("limits by date, and pages through entries that share a time", async () => {
    const org = await freshOrg("paged");
    const at = new Date("2026-03-05T10:00:00Z");
    for (const resourceId of ["a", "b", "c"]) await entry(org.orgId, { resourceId, timestamp: at });
    await entry(org.orgId, { resourceId: "later", timestamp: new Date("2026-03-06T00:00:00Z") });
    const query = { tenant: org.slug, from: "2026-03-05T00:00:00Z", before: "2026-03-06T00:00:00Z", limit: "2" };
    const first = await search(query);
    const second = await search({ ...query, cursor: first.nextCursor });
    expect([...first.items, ...second.items].map((item) => item.resourceId)).toEqual(["c", "b", "a"]);
    expect(second.nextCursor).toBeNull();
    const admin = await adminCookie();
    expect((await read(admin, { from: "yesterday" })).status).toBe(400);
    expect((await read(admin, { cursor: "wrong" })).status).toBe(400);
  });
});
