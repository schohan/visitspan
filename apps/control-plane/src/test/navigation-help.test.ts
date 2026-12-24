import { describe, expect, it } from "vitest";
import { helpTopics } from "@/lib/help/topics";
import { getMongoDb } from "@/lib/db-config";
import { navigationFor } from "@/lib/navigation/server";
import { ROLE_PERMISSIONS } from "@/lib/types";
import { freshOrg } from "./helpers";
import { landingView, placeHref, readPlace, views, viewsFor } from "@/lib/navigation/views";

const ids = (permissions: string[]) => viewsFor(permissions).map((view) => view.id);
const read = (search: string) => readPlace(new URLSearchParams(search));

describe("workspace navigation", () => {
  it("shows only the views a person can open", () => {
    expect(ids([])).toEqual(["recordings"]);
    expect(ids(["camera.view", "analytics.view"])).toEqual(["dashboard", "recordings", "reports"]);
    expect(ids(["camera.view", "camera.manage", "apikey.create"])).not.toContain("sync");
    expect(ids(["camera.view", "camera.manage", "apikey.create", "apikey.revoke"])).toContain("sync");
  });

  it("gives an administrator the settings section, and other members only the workspace", () => {
    const sections = (role: "org_admin" | "org_member" | "viewer") => new Set(viewsFor(ROLE_PERMISSIONS[role]).map((view) => view.section));
    expect(viewsFor(ROLE_PERMISSIONS.org_admin).map((view) => view.id)).toEqual(views.map((view) => view.id));
    expect(sections("org_member")).toEqual(new Set(["workspace"]));
    expect(sections("viewer")).toEqual(new Set(["workspace"]));
  });

  it("is worked out on the server for each kind of person", async () => {
    const org = await freshOrg("navigation");
    const other = await freshOrg("elsewhere");
    const user = async (email: string) => {
      const row = await (await getMongoDb()).collection("users").findOne({ email });
      return { id: String(row!.authUserId), email };
    };
    const owner = await navigationFor(await user(org.email), other.orgId, "");
    expect(owner).toMatchObject({ org: org.orgId, orgName: "navigation", superadmin: false });
    expect(owner.permissions).toContain("billing.manage");
    // A superadmin gets the platform pages, and a workspace only once they assume a role.
    const admin = await navigationFor(await user("admin@visitspan.test"), other.orgId, "a-session");
    expect(admin).toEqual({ org: "", orgName: "", permissions: [], superadmin: true, acting: null });
    expect(await navigationFor(null, org.orgId, "")).toMatchObject({ org: "", permissions: [], superadmin: false });
  });

  it("lands on a view the person can open", () => {
    for (const permissions of [[], ["analytics.view"], ["camera.view"]]) {
      expect(ids(permissions)).toContain(landingView(permissions));
    }
    expect(landingView(["analytics.view"])).toBe("dashboard");
  });

  it("reads the addresses it writes, and older ones", () => {
    for (const { id } of views) {
      expect(readPlace(new URL(placeHref("abc", id), "http://app.test").searchParams)).toEqual({ org: "abc", video: "", view: id });
    }
    // A link to a recording opens that recording, with or without the old view name.
    for (const link of ["org=ABC&video=DEF", "org=ABC&view=review&video=DEF", "org=ABC&view=recordings&video=DEF"]) {
      expect(read(link)).toEqual({ org: "abc", video: "def", view: "recordings" });
    }
    const renamed = { activity: "dashboard", review: "recordings", reporting: "reports", setup: "locations", connections: "sync" };
    for (const [old, view] of Object.entries(renamed)) expect(read(`view=${old}`).view).toBe(view);
    // The old pages carried the last recording along. Only a recording needs it.
    expect(read("view=activity&video=DEF")).toMatchObject({ video: "", view: "dashboard" });
    for (const unknown of ["nowhere", "constructor"]) expect(read(`view=${unknown}`).view).toBeNull();
  });
});

describe("page help", () => {
  // Astro pages are checked by the type of the layout's `help` property.
  it("covers every workspace view and the new organization form", () => {
    expect(Object.keys(helpTopics)).toEqual(expect.arrayContaining([...views.map((view) => view.id), "new-organization"]));
  });

  it.each(Object.entries(helpTopics))("%s explains something, with unique section titles", (_id, topic) => {
    expect(topic.purpose).toBeTruthy();
    for (const section of topic.sections) {
      expect((section.steps?.length ?? 0) + (section.items?.length ?? 0) + (section.links?.length ?? 0), section.title).toBeGreaterThan(0);
    }
    const titles = topic.sections.map((section) => section.title);
    expect(new Set(titles).size).toBe(titles.length);
  });
});
