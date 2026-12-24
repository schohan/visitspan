import Stripe from "stripe";
import { randomUUID } from "node:crypto";
import { HttpError, json, jsonError } from "@/lib/errors";
import { auditMutation, runTenant, withRequest } from "@/lib/middleware/tenant";
import { resolveFlag } from "@/lib/modules/flags/flags";
import { tierLimits } from "@/lib/modules/rbac/seed";
import { visiblePlans } from "@/lib/site/config";
import { currentPlans } from "@/lib/site/prices";
import type { BillingDoc, PlanName } from "@/lib/types";
import { isRecord, parseObjectId, readJson } from "@/lib/validate";
import { closeDiscount, discountForCheckout, openDiscount, publicDiscount, type RedemptionDoc } from "./discounts";
import { billingFor } from "./seats";
import { settings } from "@/lib/settings";

type Account = BillingDoc & {
  providerStatus?: string;
  pending?: { nonce: string; price: string; until: Date };
  syncing?: Date;
};
const plans = ["team", "platform"] as const;
const intervals = ["monthly", "yearly"] as const;

export function stripeConfig() {
  const secret = settings.stripeSecret;
  const webhook = settings.stripeWebhookSecret;
  const base = settings.origin;
  if (import.meta.env.PROD || settings.isProductionBuild || !secret.startsWith("sk_test_") || !webhook.startsWith("whsec_") || !base) return null;
  const prices = plans.flatMap(plan => intervals.map(interval => ({
    plan, interval, id: settings.stripePrice(plan, interval),
  }))).filter(row => /^price_[a-zA-Z0-9]+$/.test(row.id));
  if (!prices.length || new Set(prices.map(p => p.id)).size !== prices.length) return null;
  return { secret, webhook, prices, origin: new URL(base).origin };
}

export function stripeClient(secret: string) {
  return new Stripe(secret, { maxNetworkRetries: 1, timeout: 8000 });
}

export function startCheckout(request: Request, orgId: string) {
  return withRequest(request, ctx => runTenant(ctx, orgId, "billing.manage", async tenant => {
    if (tenant.actor.type !== "user") throw new HttpError(403, "Sign in to manage billing", "USER_REQUIRED");
    const enabled = await resolveFlag(tenant.db, "enableBillingCheckout", tenant.orgId, tenant.org.plan);
    const config = stripeConfig();
    const account = await billingFor(ctx.db, tenant.orgId) as Account;
    const catalog = await currentPlans(ctx.db);
    const options = [];
    for (const row of config?.prices ?? []) {
      const plan = catalog?.plans.find(p => p.visible && p.id === row.plan);
      const amount = plan?.price.amounts.USD?.[row.interval];
      if (!plan || !amount) continue;
      const limits = await tierLimits(ctx.db, row.plan);
      if (limits.maxSeats !== plan.limits.seats || limits.maxTeams !== plan.limits.teams) continue;
      options.push({ ...row, name: plan.name, amount: Math.round(amount * (row.interval === "yearly" ? 12 : 1) * 100) });
    }
    if (request.method === "GET") {
      const response = json({
        plan: account.plan, usage: account.usage, limits: account.limits,
        status: account.providerStatus,
        subscribed: Boolean(account.stripeSubscriptionId),
        catalog: catalog && { ...catalog, plans: visiblePlans(catalog) },
        discount: publicDiscount(await openDiscount(ctx.db, tenant.orgId)),
        portal: !!(enabled === true && config && account.stripeCustomerId),
        offers: enabled === true && account.plan === "free" && !account.stripeSubscriptionId
          ? options.map(({ name, plan, interval, amount }) => ({ name, plan, interval, amount })) : [],
      });
      response.headers.set("cache-control", "private, no-store");
      return response;
    }
    if (enabled !== true) return jsonError(403, "Billing checkout is disabled", "BILLING_CHECKOUT_DISABLED");
    if (!config) return jsonError(503, "Test billing is not configured", "CHECKOUT_NOT_CONFIGURED");
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Choose a plan", "INVALID_PLAN");
    const stripe = stripeClient(config.secret);
    const returnUrl = config.origin + "/app?view=billing&org=" + tenant.orgId;
    const store = ctx.db.collection<Account>("billingAccounts");
    const key = { organizationId: tenant.orgId, _id: account._id };
    try {
      if (body.portal === true && account.stripeCustomerId) {
        const portal = await stripe.billingPortal.sessions.create({ customer: account.stripeCustomerId, return_url: returnUrl });
        return json({ url: portal.url });
      }
      const offer = options.find(row => row.plan === body.plan && row.interval === body.interval);
      if (!offer) throw new HttpError(400, "Choose an available plan", "INVALID_PLAN");
      if (account.stripeSubscriptionId || account.plan !== "free") throw new HttpError(409, "Manage the current plan first", "ALREADY_SUBSCRIBED");
      const price = await stripe.prices.retrieve(offer.id);
      if (price.livemode || !price.active || price.currency !== "usd" || price.unit_amount !== offer.amount ||
          price.recurring?.interval !== (offer.interval === "monthly" ? "month" : "year") ||
          price.recurring.interval_count !== 1 || price.recurring.usage_type !== "licensed") {
        throw new HttpError(409, "Price does not match the published terms", "PRICE_MISMATCH");
      }
      let customer = account.stripeCustomerId;
      if (!customer) {
        const created = await stripe.customers.create({ metadata: { organizationId: String(tenant.orgId) } },
          { idempotencyKey: "customer-" + account._id });
        const updated = await store.updateOne({ ...key, stripeCustomerId: null }, { $set: { stripeCustomerId: created.id } });
        if (!updated.matchedCount) throw new HttpError(409, "Refresh billing and try again", "BILLING_CHANGED");
        customer = created.id;
      }
      const now = new Date();
      const pending = { nonce: randomUUID(), price: price.id, until: new Date(+now + 3600000) };
      const locked = await store.findOneAndUpdate({ ...key, plan: "free", stripeSubscriptionId: null,
        $or: [{ pending: { $exists: false } }, { "pending.until": { $lte: now } }] },
        { $set: { pending } }, { returnDocument: "after" });
      const attempt = locked?.pending ?? account.pending;
      if (!attempt || attempt.price !== price.id || attempt.until <= now) {
        throw new HttpError(409, "An existing checkout is pending. Retry the original plan or wait one hour.", "PENDING");
      }
      const discount = await discountForCheckout(ctx.db, tenant.orgId, offer.plan);
      const session = await stripe.checkout.sessions.create({
        mode: "subscription", customer, line_items: [{ price: price.id, quantity: 1 }],
        ...(discount ? { discounts: [{ coupon: await couponFor(stripe, discount) }] } : {}),
        subscription_data: { metadata: { organizationId: String(tenant.orgId) } },
        success_url: returnUrl + "&billing=returned", cancel_url: returnUrl,
        expires_at: Math.floor(+attempt.until / 1000),
      }, { idempotencyKey: attempt.nonce });
      await auditMutation(tenant, "billing.checkout", "billingAccount", String(account._id), null, { plan: offer.plan, interval: offer.interval, discount: discount?.code ?? null });
      return json({ url: session.url });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return jsonError(502, "Billing is temporarily unavailable. Retry the same plan.", "PROVIDER_ERROR");
    }
  }));
}

/** One Stripe coupon for each use of a code, so Stripe cannot apply it twice either. */
async function couponFor(stripe: Stripe, discount: RedemptionDoc): Promise<string> {
  const coupon = await stripe.coupons.create({
    name: discount.code, percent_off: discount.percentOff, max_redemptions: 1,
    ...(discount.months === null ? { duration: "forever" } : { duration: "repeating", duration_in_months: discount.months }),
  }, { idempotencyKey: "discount-" + discount._id });
  return coupon.id;
}

export function stripeWebhook(request: Request) {
  return withRequest(request, async ({ db }) => {
    const config = stripeConfig();
    if (!config) return jsonError(503, "Billing unavailable", "DISABLED");
    const stripe = stripeClient(config.secret);
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(await request.text(), request.headers.get("stripe-signature") ?? "", config.webhook);
    } catch {
      return jsonError(400, "Invalid signature", "SIGNATURE");
    }
    if (event.livemode) return jsonError(400, "Test events only", "MODE");
    if (!event.type.startsWith("customer.subscription.")) return json({ ignored: true });
    const subscription = event.data.object as Stripe.Subscription;
    const customer = subscription.customer;
    if (typeof customer !== "string" || !/^cus_[a-zA-Z0-9]+$/.test(customer)) return json({ ignored: true });
    const store = db.collection<Account>("billingAccounts");
    const organizationId = parseObjectId(subscription.metadata?.organizationId ?? "");
    if (!organizationId) return json({ ignored: true });
    const account = await store.findOne({ organizationId, stripeCustomerId: customer });
    if (!account) return json({ ignored: true });
    const key = { _id: account._id, organizationId, stripeCustomerId: customer };
    const syncing = new Date();
    const lock = await store.updateOne({ ...key, $or: [{ syncing: { $exists: false } }, { syncing: { $lt: new Date(+syncing - 120000) } }] },
      { $set: { syncing } });
    if (!lock.matchedCount) return jsonError(503, "Retry later", "BUSY");
    try {
      // Resolve the current subscription, including for replayed or out-of-order events.
      const list = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
      const current = list.data.filter(s => s.metadata.organizationId === String(organizationId) &&
        s.status !== "canceled" && s.status !== "incomplete_expired");
      if (list.has_more || current.length > 1) return jsonError(409, "Review duplicate subscriptions", "AMBIGUOUS");
      const sub = current[0];
      let plan: PlanName = "free";
      if (sub) {
        const item = sub.items.data[0];
        const match = config.prices.find(p => p.id === item?.price.id);
        if (!match || sub.items.data.length !== 1 || item?.quantity !== 1 || sub.livemode) return jsonError(409, "Unknown subscription", "UNKNOWN_PRICE");
        if (["active", "trialing", "past_due"].includes(sub.status)) plan = match.plan;
      }
      const limits = await tierLimits(db, plan);
      const updatedAt = new Date();
      const result = await store.updateOne({ ...key, syncing }, {
        $set: { plan, limits, stripeSubscriptionId: sub?.id ?? null, providerStatus: sub?.status ?? "canceled", updatedAt },
        ...(sub ? { $unset: { pending: "" } } : {}),
      });
      if (!result.matchedCount) return jsonError(503, "Retry later", "BUSY");
      await db.collection("organizations").updateOne({ _id: organizationId, organizationId }, { $set: { plan, updatedAt } });
      if (plan !== "free") await closeDiscount(db, organizationId);
      return json({ received: true });
    } catch {
      return jsonError(503, "Retry later", "RECONCILIATION_FAILED");
    } finally {
      await store.updateOne({ ...key, syncing }, { $unset: { syncing: "" } });
    }
  });
}
