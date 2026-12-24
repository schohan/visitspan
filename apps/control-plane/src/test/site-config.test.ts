import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getSiteConfigReport } from "@/lib/site/admin";
import {
  bundledConfigDir,
  loadPublicSite,
  loadSiteConfigSnapshot,
  resetSiteConfigCache,
  visiblePlans,
} from "@/lib/site/config";
import { fillCompany, parseLegalConfig, parsePlansConfig, parseSiteConfig } from "@/lib/site/validate";
import { adminCookie, cookieFor, jsonRequest } from "@/test/helpers";

function bundled(file: "site.json" | "plans.json" | "legal.json"): any {
  return JSON.parse(readFileSync(join(bundledConfigDir(), file), "utf8"));
}

describe("shipped site config", () => {
  it("is valid", () => {
    expect(parseSiteConfig(bundled("site.json")).issues).toEqual([]);
    expect(parsePlansConfig(bundled("plans.json")).issues).toEqual([]);
    expect(parseLegalConfig(bundled("legal.json")).issues).toEqual([]);
  });

  it("uses plan ids and limits the app already enforces", async () => {
    const { value } = parsePlansConfig(bundled("plans.json"));
    const ids = value!.plans.map((plan) => plan.id);
    expect(ids).toEqual(["free", "team", "platform", "enterprise"]);
    const { planDrift } = await import("@/lib/site/admin");
    const { getMongoDb } = await import("@/lib/db-config");
    resetSiteConfigCache();
    expect(await planDrift(await getMongoDb(), loadSiteConfigSnapshot().plans.value)).toEqual([]);
  });
});

describe("validation", () => {
  it("lists every problem with its path", () => {
    const plans = bundled("plans.json");
    plans.currencies = ["dollars", "USD"];
    plans.plans[1].price = { label: null, unit: null, amounts: { USD: { monthly: -5, yearly: null } } };
    plans.plans[1].cta.href = "javascript:alert(1)";
    plans.plans[2].id = plans.plans[0].id;
    const { value, issues } = parsePlansConfig(plans);
    expect(value).toBeNull();
    const paths = issues.map((issue) => issue.path);
    expect(paths).toContain("currencies[0]");
    expect(paths).toContain("plans[1].price.amounts.USD.monthly");
    expect(paths).toContain("plans[1].price.amounts.USD.yearly");
    expect(paths).toContain("plans[1].cta.href");
    expect(paths).toContain("plans[2].id");
  });

  it("rejects unsafe links in site copy", () => {
    const site = bundled("site.json");
    site.hero.primaryCta.href = "//evil.example";
    site.footer.links[0].href = "data:text/html,x";
    const { issues } = parseSiteConfig(site);
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(["hero.primaryCta.href", "footer.links[0].href"]),
    );
  });

  it("requires a price or a label, one highlighted plan at most, and a visible plan", () => {
    const plans = bundled("plans.json");
    plans.plans.forEach((plan: any) => {
      plan.highlighted = true;
      plan.visible = false;
    });
    const { issues } = parsePlansConfig(plans);
    const messages = issues.map((issue) => issue.message).join("|");
    expect(messages).toContain("at least one plan must be visible");
    expect(messages).toContain("only one plan can be highlighted");
  });

  it("allows a custom label in place of a price", () => {
    const { value, issues } = parsePlansConfig(bundled("plans.json"));
    expect(issues).toEqual([]);
    const enterprise = value!.plans.find((plan) => plan.id === "enterprise")!;
    expect(enterprise.price).toEqual({ amounts: {}, label: "Custom", unit: null });
  });

  it("hides plans marked not visible", () => {
    const plans = bundled("plans.json");
    plans.plans[0].visible = false;
    const { value } = parsePlansConfig(plans);
    expect(visiblePlans(value!).map((plan) => plan.id)).toEqual(["team", "platform", "enterprise"]);
  });
});

describe("legal pages", () => {
  it("ships terms, privacy, and cookies, all listed in the footer", () => {
    const { value } = parseLegalConfig(bundled("legal.json"));
    expect(value!.pages.map((page) => page.slug)).toEqual(["terms", "privacy", "cookies"]);
    expect(value!.pages.every((page) => page.footer && page.sections.length > 0)).toBe(true);
  });

  it("fills company tokens and leaves unknown ones alone", () => {
    const { value } = parseLegalConfig(bundled("legal.json"));
    const text = fillCompany("Write to {{privacyEmail}} at {{name}}. {{unknown}}", value!.company);
    expect(text).toBe(`Write to ${value!.company.privacyEmail} at ${value!.company.name}. {{unknown}}`);
  });

  it("rejects slugs that collide with other routes, duplicates, and bad dates", () => {
    const legal = bundled("legal.json");
    legal.pages[0].slug = "login";
    legal.pages[1].slug = "cookies";
    legal.pages[2].updated = "yesterday";
    const { value, issues } = parseLegalConfig(legal);
    expect(value).toBeNull();
    const paths = issues.map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(["pages[0].slug", "pages[2].slug", "pages[2].updated"]));
  });

  it("leaves the landing page up when only legal.json is broken", () => {
    const dir = mkdtempSync(join(tmpdir(), "site-config-"));
    const previous = process.env.SITE_CONFIG_DIR;
    try {
      process.env.SITE_CONFIG_DIR = dir;
      resetSiteConfigCache();
      writeFileSync(join(dir, "legal.json"), "{ nope");
      expect(loadPublicSite()).not.toBeNull();
      expect(loadSiteConfigSnapshot().legal.issues[0]!.message).toContain("invalid JSON");
    } finally {
      if (previous === undefined) delete process.env.SITE_CONFIG_DIR;
      else process.env.SITE_CONFIG_DIR = previous;
      resetSiteConfigCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("loader", () => {
  let dir: string;
  const previous = process.env.SITE_CONFIG_DIR;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "site-config-"));
    process.env.SITE_CONFIG_DIR = dir;
    resetSiteConfigCache();
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.SITE_CONFIG_DIR;
    else process.env.SITE_CONFIG_DIR = previous;
    resetSiteConfigCache();
    rmSync(dir, { recursive: true, force: true });
  });

  function write(file: string, content: unknown, mtimeSeconds: number) {
    const path = join(dir, file);
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
    utimesSync(path, mtimeSeconds, mtimeSeconds);
  }

  it("falls back to the bundled file for anything missing from the override folder", () => {
    const plans = bundled("plans.json");
    plans.plans[1].price.amounts.USD.monthly = 123;
    write("plans.json", plans, 1_700_000_000);

    const snapshot = loadSiteConfigSnapshot();
    expect(snapshot.plans.path).toBe(join(dir, "plans.json"));
    expect(snapshot.site.path).toBe(join(bundledConfigDir(), "site.json"));
    expect(loadPublicSite()!.plans.plans[1]!.price.amounts.USD!.monthly).toBe(123);
  });

  it("picks up an edit without a restart", () => {
    const plans = bundled("plans.json");
    write("plans.json", plans, 1_700_000_000);
    expect(loadPublicSite()!.plans.plans[1]!.price.amounts.USD!.monthly).toBe(99);

    plans.plans[1].price.amounts.USD.monthly = 149;
    write("plans.json", plans, 1_700_000_100);
    expect(loadPublicSite()!.plans.plans[1]!.price.amounts.USD!.monthly).toBe(149);
  });

  it("keeps serving the last good version when an edit breaks the file", () => {
    write("plans.json", bundled("plans.json"), 1_700_000_000);
    expect(loadPublicSite()).not.toBeNull();

    write("plans.json", "{ not json", 1_700_000_100);
    const snapshot = loadSiteConfigSnapshot();
    expect(snapshot.plans.stale).toBe(true);
    expect(snapshot.plans.issues[0]!.message).toContain("invalid JSON");
    expect(loadPublicSite()!.plans.plans).toHaveLength(4);

    write("plans.json", bundled("plans.json"), 1_700_000_200);
    expect(loadSiteConfigSnapshot().plans.issues).toEqual([]);
  });

  it("returns nothing when a file has never been valid", () => {
    write("plans.json", "{ not json", 1_700_000_000);
    expect(loadPublicSite()).toBeNull();
    expect(loadSiteConfigSnapshot().plans.stale).toBe(false);
  });
});

describe("GET /api/admin/site-config", () => {
  it("requires sign-in", async () => {
    const response = await getSiteConfigReport(new Request("http://localhost/api/admin/site-config"));
    expect(response.status).toBe(401);
  });

  it("rejects people who are not superadmin", async () => {
    const cookie = await cookieFor(`plain-${crypto.randomUUID()}@visitspan.test`);
    const response = await getSiteConfigReport(jsonRequest("http://localhost/api/admin/site-config", cookie, "GET"));
    expect(response.status).toBe(403);
  });

  it("returns files, issues, and the served plans to a superadmin", async () => {
    const response = await getSiteConfigReport(
      jsonRequest("http://localhost/api/admin/site-config", await adminCookie(), "GET"),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.files.map((file: { file: string }) => file.file)).toEqual(["site.json", "plans.json", "legal.json"]);
    expect(body.plans.plans.map((plan: { id: string }) => plan.id)).toEqual(["free", "team", "platform", "enterprise"]);
    expect(body.drift).toEqual([]);
  });
});
