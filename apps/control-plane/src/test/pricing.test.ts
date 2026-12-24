import { afterEach, describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { startCheckout } from "@/lib/modules/billing/checkout";
import { closeDiscount, createDiscount, discountForCheckout, listDiscounts, redeemDiscount, removeDiscount, updateDiscount } from "@/lib/modules/billing/discounts";
import { getPricing, savePricing } from "@/lib/modules/billing/pricing";
import { loadPublicSite } from "@/lib/site/config";
import { publicPlans } from "@/lib/site/prices";
import { ObjectId } from "mongodb";
import { adminCookie, freshOrg, jsonRequest } from "./helpers";

const base = "http://localhost/api";
type Org = Awaited<ReturnType<typeof freshOrg>>;

const create = (cookie: string, body: object) => createDiscount(jsonRequest(`${base}/admin/discounts`, cookie, "POST", body));
const redeem = (org: Org, code: string, cookie = org.cookie) =>
  redeemDiscount(jsonRequest(`${base}/orgs/${org.orgId}/billing/discount`, cookie, "POST", { code }), org.orgId);
const remove = (org: Org) => removeDiscount(jsonRequest(`${base}/orgs/${org.orgId}/billing/discount`, org.cookie, "DELETE"), org.orgId);
const update = (cookie: string, id: string, body: object) => updateDiscount(jsonRequest(`${base}/admin/discounts/${id}`, cookie, "PATCH", body), id);
const save = (cookie: string, body: unknown) => savePricing(jsonRequest(`${base}/admin/pricing`, cookie, "PUT", body));
const used = async (code: string) => (await (await getMongoDb()).collection("discountCodes").findOne({ code }))?.redemptions;
const newCode = () => `T-${crypto.randomUUID().slice(0, 8)}`.toUpperCase();

async function code(admin: string, terms: object = {}) {
  const response = await create(admin, { code: newCode(), percentOff: 20, maxRedemptions: 1, ...terms });
  expect(response.status).toBe(201);
  return (await response.json()).discount as { id: string; code: string };
}

afterEach(async () => {
  resetRateLimiter();
  await (await getMongoDb()).collection("systemConfig").deleteOne({ key: "pricing" });
});

describe("pricing", () => {
  it("can be read and changed only by a superadmin", async () => {
    const org = await freshOrg("pricing-owner");
    expect((await getPricing(jsonRequest(`${base}/admin/pricing`, org.cookie, "GET"))).status).toBe(403);
    expect((await save(org.cookie, loadPublicSite()!.plans)).status).toBe(403);
    expect((await save("", loadPublicSite()!.plans)).status).toBe(401);
  });

  it("replaces the sample prices on the public page and in Billing, and records the change", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("pricing-reader");
    const pricing = structuredClone(loadPublicSite()!.plans);
    expect(await publicPlans()).toEqual(pricing);

    pricing.currencies = ["JPY", "USD"];
    for (const plan of pricing.plans) if (plan.price.label === null) plan.price.amounts = { JPY: { monthly: 9000, yearly: 8000 }, USD: { monthly: 60, yearly: 50 } };
    pricing.plans[1]!.limits = { seats: 9999, teams: 9999 };
    expect((await save(admin, pricing)).status).toBe(200);

    const shown = await publicPlans();
    expect(shown?.currencies).toEqual(["JPY", "USD"]);
    expect(shown?.plans[1]?.price.amounts.JPY).toEqual({ monthly: 9000, yearly: 8000 });
    expect(shown?.plans[1]?.limits).toEqual({ seats: 25, teams: 10 });
    const billing = await (await startCheckout(jsonRequest(`${base}/orgs/${org.orgId}/billing/checkout`, org.cookie, "GET"), org.orgId)).json();
    expect(billing.catalog.currencies).toEqual(["JPY", "USD"]);
    expect(await (await getMongoDb()).collection("auditLogs").countDocuments({ action: "pricing.update" })).toBeGreaterThan(0);
  });

  it("refuses a missing price, an unknown currency and a missing plan", async () => {
    const admin = await adminCookie();
    const pricing = loadPublicSite()!.plans;
    const noPrice = structuredClone(pricing);
    delete noPrice.plans[1]!.price.amounts.EUR;
    expect((await save(admin, noPrice)).status).toBe(400);
    expect((await save(admin, { ...pricing, currencies: ["USD", "ZZQ"] })).status).toBe(400);
    expect((await save(admin, { ...pricing, plans: pricing.plans.slice(1) })).status).toBe(400);
    expect(await publicPlans()).toEqual(pricing);
  });
});

describe("discount codes", () => {
  it("are listed, created and changed only by a superadmin", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("codes-owner");
    const made = await code(admin);
    expect((await listDiscounts(jsonRequest(`${base}/admin/discounts`, org.cookie, "GET"))).status).toBe(403);
    expect((await create(org.cookie, { code: newCode(), percentOff: 100, maxRedemptions: 5 })).status).toBe(403);
    expect((await update(org.cookie, made.id, { maxRedemptions: 50 })).status).toBe(403);
    expect((await create(admin, { code: made.code.toLowerCase(), percentOff: 5, maxRedemptions: 1 })).status).toBe(409);
    for (const bad of [{ percentOff: 0 }, { percentOff: 101 }, { maxRedemptions: 0 }, { maxRedemptions: 1.5 }, { code: "a b" }, { plans: ["free"] }]) {
      expect((await create(admin, { code: newCode(), percentOff: 10, maxRedemptions: 1, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("stop at the configured number of uses, even when everyone enters one at once", async () => {
    const made = await code(await adminCookie(), { maxRedemptions: 2 });
    const orgs = [];
    for (let index = 0; index < 5; index++) orgs.push(await freshOrg(`rush-${index}`));
    const statuses = (await Promise.all(orgs.map((org) => redeem(org, made.code)))).map((response) => response.status).sort();
    expect(statuses).toEqual([201, 201, 404, 404, 404]);
    expect(await used(made.code)).toBe(2);
  });

  it("count once for an organization that enters the same code twice at once", async () => {
    const made = await code(await adminCookie(), { maxRedemptions: 5 });
    const org = await freshOrg("double");
    const statuses = (await Promise.all([redeem(org, made.code), redeem(org, made.code)])).map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(await used(made.code)).toBe(1);
  });

  it("refuse unknown, ended and switched-off codes with the same answer", async () => {
    const admin = await adminCookie();
    const org = await freshOrg("refused");
    const ended = await code(admin, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const off = await code(admin);
    expect((await update(admin, off.id, { active: false })).status).toBe(200);
    const answers = [];
    for (const value of ["NOPE", ended.code, off.code]) {
      const response = await redeem(org, value);
      answers.push([response.status, (await response.json()).code]);
    }
    expect(answers).toEqual(Array(3).fill([404, "DISCOUNT_INVALID"]));
    expect(await used(off.code)).toBe(0);
  });

  it("belong to one organization, and can be given back until a checkout uses them", async () => {
    const made = await code(await adminCookie(), { plans: ["team"] });
    const org = await freshOrg("holder");
    const other = await freshOrg("outsider");
    expect((await redeem(org, made.code, other.cookie)).status).toBe(403);
    expect((await redeem(org, ` ${made.code.toLowerCase()} `)).status).toBe(201);
    expect((await remove(other)).status).toBe(409);
    expect((await remove(org)).status).toBe(200);
    expect(await used(made.code)).toBe(0);

    expect((await redeem(org, made.code)).status).toBe(201);
    const db = await getMongoDb();
    const id = new ObjectId(org.orgId);
    expect(await discountForCheckout(db, id, "platform")).toBeNull();
    expect((await discountForCheckout(db, id, "team"))?.code).toBe(made.code);
    expect((await remove(org)).status).toBe(409);
    await closeDiscount(db, id);
    expect((await redeem(org, made.code)).status).toBe(404);
    expect(await used(made.code)).toBe(1);
  });

  it("limit how many codes one person can try", async () => {
    const org = await freshOrg("guesser");
    const statuses = [];
    for (let index = 0; index < 11; index++) statuses.push((await redeem(org, `GUESS-${index}`)).status);
    expect(statuses).toEqual([...Array(10).fill(404), 429]);
  });
});
