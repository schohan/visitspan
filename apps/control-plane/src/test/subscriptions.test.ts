import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { afterEach, expect, it, vi } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { startCheckout, stripeConfig, stripeWebhook } from "@/lib/modules/billing/checkout";
import { createDiscount, openDiscount, redeemDiscount } from "@/lib/modules/billing/discounts";
import { adminCookie, freshOrg, jsonRequest } from "./helpers";

const mock = vi.hoisted(() => ({
  checkout: vi.fn(), price: vi.fn(), customer: vi.fn(), list: vi.fn(), portal: vi.fn(), coupon: vi.fn(),
}));
vi.mock("stripe", async importOriginal => {
  const { default: Original } = await importOriginal<typeof import("stripe")>();
  return { default: class extends Original {
    constructor(key: string) {
      super(key);
      this.checkout.sessions.create = mock.checkout;
      this.prices.retrieve = mock.price;
      this.customers.create = mock.customer;
      this.coupons.create = mock.coupon;
      this.subscriptions.list = mock.list;
      this.billingPortal.sessions.create = mock.portal;
    }
  } };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function configure() {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("STRIPE_TEAM_MONTHLY", "price_team");
  vi.stubEnv("STRIPE_TEAM_YEARLY", "price_year");
  vi.stubEnv("STRIPE_PLATFORM_MONTHLY", "");
  vi.stubEnv("STRIPE_PLATFORM_YEARLY", "");
}

it("rejects duplicate price mappings, live secrets and production use", () => {
  configure();
  expect(stripeConfig()?.prices).toHaveLength(2);
  vi.stubEnv("STRIPE_TEAM_YEARLY", "price_team");
  expect(stripeConfig()).toBeNull();
  configure();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_fixture");
  expect(stripeConfig()).toBeNull();
  configure();
  vi.stubEnv("NODE_ENV", "production");
  expect(stripeConfig()).toBeNull();
});

it("checks catalog prices, isolates billing and reconciles signed events against current subscriptions", async () => {
  configure();
  const db = await getMongoDb();
  const org = await freshOrg("subscription");
  const other = await freshOrg("different-hotel");
  const organizationId = new ObjectId(org.orgId);
  const account = () => db.collection("billingAccounts").findOne({ organizationId });
  await db.collection("systemConfig").insertOne({ key: "enableBillingCheckout", scope: "org", scopeId: org.orgId, value: true });
  const url = "http://localhost/api/orgs/" + org.orgId + "/billing/checkout";
  const post = (body: object, cookie = org.cookie) => startCheckout(jsonRequest(url, cookie, "POST", body), org.orgId);
  const choice = { plan: "team", interval: "monthly" };
  expect((await post(choice, other.cookie)).status).toBe(403);
  expect((await post({ ...choice, plan: "enterprise" })).status).toBe(400);
  const get = await startCheckout(jsonRequest(url, org.cookie, "GET"), org.orgId);
  expect((await get.json()).offers.map((p: {amount: number}) => p.amount)).toEqual([9900, 94800]);
  const price = { id: "price_team", active: true, currency: "usd", unit_amount: 9900,
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } };
  mock.price.mockResolvedValueOnce({ ...price, unit_amount: 1 }).mockResolvedValue(price);
  expect((await post(choice)).status).toBe(409);
  expect(mock.checkout).not.toHaveBeenCalled();
  const code = { code: "SUBSCRIBE-25", percentOff: 25, months: 3, maxRedemptions: 1, plans: ["team"] };
  expect((await createDiscount(jsonRequest("http://localhost/api/admin/discounts", await adminCookie(), "POST", code))).status).toBe(201);
  expect((await redeemDiscount(jsonRequest(url, org.cookie, "POST", { code: code.code }), org.orgId)).status).toBe(201);
  mock.coupon.mockResolvedValue({ id: "coupon_1" });
  mock.customer.mockResolvedValue({ id: "cus_123" });
  mock.checkout.mockResolvedValue({ url: "https://checkout.stripe.com/test" });
  expect((await post(choice)).status).toBe(200);
  expect((await post(choice)).status).toBe(200);
  expect(mock.checkout.mock.calls[0]?.[1]).toEqual(mock.checkout.mock.calls[1]?.[1]);
  expect(mock.checkout.mock.calls[0]?.[0]).toMatchObject({ discounts: [{ coupon: "coupon_1" }] });
  expect(mock.checkout.mock.calls[1]?.[0]).toEqual(mock.checkout.mock.calls[0]?.[0]);
  expect(mock.coupon.mock.calls[0]).toMatchObject([{ percent_off: 25, duration: "repeating", duration_in_months: 3, max_redemptions: 1 }, {}]);
  expect(mock.coupon.mock.calls[1]?.[1]).toEqual(mock.coupon.mock.calls[0]?.[1]);
  expect((await account())?.plan).toBe("free");
  expect(await openDiscount(db, organizationId)).not.toBeNull();
  const sub = { id: "sub_123", customer: "cus_123", metadata: { organizationId: org.orgId }, status: "active",
    items: { data: [{ price, quantity: 1 }] } };
  const sdk = new Stripe("sk_test_fixture");
  const deliver = (signature = true, target = org.orgId) => {
    const payload = JSON.stringify({ id: "evt_test", type: "customer.subscription.updated", livemode: false,
      data: { object: { ...sub, metadata: { organizationId: target } } } });
    const header = sdk.webhooks.generateTestHeaderString({ payload, secret: "whsec_fixture" });
    return stripeWebhook(new Request("http://localhost/api/webhooks/stripe", {
      method: "POST", body: payload, headers: { "stripe-signature": signature ? header : "wrong" },
    }));
  };
  expect((await deliver(false)).status).toBe(400);
  await deliver(true, other.orgId);
  expect(mock.list).not.toHaveBeenCalled();
  mock.list.mockResolvedValue({ data: [sub] });
  expect((await deliver()).status).toBe(200);
  expect((await deliver()).status).toBe(200);
  expect(await account()).toMatchObject({ plan: "team", limits: { maxSeats: 25, maxTeams: 10 } });
  expect(await openDiscount(db, organizationId)).toBeNull();
  expect((await post(choice)).status).toBe(409);
  mock.portal.mockResolvedValue({ url: "https://billing.stripe.com/test" });
  expect((await post({ portal: true })).status).toBe(200);
  mock.list.mockResolvedValue({ data: [{ ...sub, status: "canceled" }] });
  expect((await deliver()).status).toBe(200);
  expect(await account()).toMatchObject({ plan: "free", limits: { maxSeats: 5, maxTeams: 3 } });
  expect((await db.collection("organizations").findOne({ _id: organizationId }))?.plan).toBe("free");
});
