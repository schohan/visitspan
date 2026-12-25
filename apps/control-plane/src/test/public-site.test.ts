import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bundledConfigDir } from "@/lib/site/config";
import { absolute, publicCta, robots, sitemap } from "@/lib/site/metadata";
import type { SiteConfig } from "@/lib/site/types";
import { parsePlansConfig, parseSiteConfig } from "@/lib/site/validate";

const bundled = (file: string) => JSON.parse(readFileSync(join(bundledConfigDir(), file), "utf8"));
const site: SiteConfig = parseSiteConfig(bundled("site.json")).value!;

/** The test that shows each claim on the public site is true: [file, title]. Paths are from apps/. */
const web = "control-plane/src/test";
const journeys = "control-plane/e2e/journeys.test.ts";
const proof: Record<string, [string, string]> = {
  // Features, by ID.
  counts: [`${web}/traffic.test.ts`, "puts each passage in its hour and marks hours without footage"],
  footage: [journeys, "the dashboard finds the footage, and an hour in the chart plays it"],
  inside: [`${web}/traffic.test.ts`, "estimates people inside from opening time to the last counted footage"],
  stay: [`${web}/traffic.test.ts`, "estimates the average stay only for whole, covered and balanced days"],
  gaps: [`${web}/traffic.test.ts`, "leaves unknown totals empty instead of zero"],
  reports: [`${web}/reports.test.ts`, "export the days as CSV, with unknown numbers left empty"],
  chat: [`${web}/reporting-assistant.test.ts`, "keeps web clarification state in the authorized conversation and reads exact report counts"],
  sync: [`${web}/connections.test.ts`, "sends stable exports to one camera, deduplicates and denies revoked or foreign tokens"],
  roles: [`${web}/navigation-help.test.ts`, "shows only the views a person can open"],
  // Places, by ID.
  hotel: [`${web}/traffic.test.ts`, "puts each passage in its hour and marks hours without footage"],
  warehouse: [`${web}/traffic.test.ts`, "estimates people inside from opening time to the last counted footage"],
  mall: [`${web}/reports.test.ts`, "compare every active location with the period before"],
  bus: [journeys, "a bus shows the words of a bus, next to the hotel's own"],
  // Short claims, by their text.
  "Works with MP4 and MOV files from your recorder": [`${web}/videos.test.ts`, "uses each uploaded video's last-modified time when embedded metadata is missing"],
  "People are counted, not identified": ["execution-plane/tests/test_pipeline.py", "Counting must never look for faces."],
  "No live stream to set up": [journeys, "they upload yesterday's recording and it is counted"],
  "Each organization sees only its own footage": [`${web}/preview.test.ts`, "keeps footage inside the organization, and from people who may not see cameras"],
  "You choose how many days video is kept": [`${web}/recordings.test.ts`, "applies retention once a day, keeps counts, and finishes an interrupted removal"],
  "Each person sees only what their role allows": [`${web}/navigation-help.test.ts`, "shows only the views a person can open"],
  "All counting and reporting features": [`${web}/reports.test.ts`, "compare every active location with the period before"],
  "MP4 and MOV uploads, and folder sync": [`${web}/connections.test.ts`, "sends stable exports to one camera, deduplicates and denies revoked or foreign tokens"],
};

afterEach(() => vi.unstubAllEnvs());

describe("every claim on the public site", () => {
  const claims = [
    ...site.features.items.filter((item) => item.status === "available").map((item) => item.id),
    ...site.places.items.map((item) => item.id),
    ...site.hero.highlights,
    ...site.privacy.points,
    // Seat and team limits are checked by "uses plan ids and limits the app already enforces".
    ...parsePlansConfig(bundled("plans.json")).value!.plans.flatMap((plan) => plan.features)
      .filter((text) => !/^Up to \d+ seats and \d+ teams$/.test(text) && !/planned|by agreement/.test(text)),
  ];

  it.each([...new Set(claims)])("has a test: %s", (claim) => {
    expect(proof, `Add the test that proves "${claim}", or mark it as planned`).toHaveProperty([claim]);
    const [file, title] = proof[claim]!;
    expect(readFileSync(join(process.cwd(), "..", file), "utf8")).toContain(title);
  });

  it("states the limits each plan enforces", () => {
    for (const plan of parsePlansConfig(bundled("plans.json")).value!.plans) {
      expect(plan.features).toContain(`Up to ${plan.limits.seats} seats and ${plan.limits.teams} teams`);
    }
  });
});

describe("site.json written before places existed", () => {
  it("still loads", () => {
    const old = bundled("site.json");
    delete old.places;
    const { value, issues } = parseSiteConfig(old);
    expect(issues).toEqual([]);
    expect(value!.places.items).toEqual([]);
  });
});

describe("addresses for search engines", () => {
  it("are absolute, on the public address", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://count.example");
    expect(absolute("/pricing/")).toBe("https://count.example/pricing");
    expect(absolute("/")).toBe("https://count.example/");
  });

  it("list the public pages, and not the account pages or the app", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://count.example");
    const listed = [...sitemap().matchAll(/<loc>https:\/\/count\.example(.*?)<\/loc>/g)].map((match) => match[1]);
    expect(listed).toEqual(["/", "/pricing", "/help", "/contact", "/terms", "/privacy", "/cookies"]);
  });

  it("keep crawlers out of the app, and out of staging altogether", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://count.example");
    expect(robots()).toContain("Disallow: /app\n");
    expect(robots()).toContain("Sitemap: https://count.example/sitemap.xml");
    vi.stubEnv("VISITSPAN_ENV", "staging");
    expect(robots()).toBe("User-agent: *\nDisallow: /\n");
  });
});

describe("links to sign up", () => {
  it("lead to Contact while accounts are by invitation", () => {
    const signup = { label: "Create account", href: "/signup" };
    vi.stubEnv("VISITSPAN_SIGNUP", "open");
    expect(publicCta(signup)).toEqual(signup);
    vi.stubEnv("VISITSPAN_SIGNUP", "invite");
    expect(publicCta(signup)).toEqual({ label: "Contact us", href: "/contact" });
    expect(publicCta({ label: "Setup guide", href: "/help" }).href).toBe("/help");
  });
});
