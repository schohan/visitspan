import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json, rethrowDuplicate } from "@/lib/errors";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { consume } from "@/lib/middleware/rate-limit";
import { auditMutation, requireSuperadmin, runTenant, withRequest } from "@/lib/middleware/tenant";
import { billingFor, isPlan } from "@/lib/modules/billing/seats";
import { iso, type BillingDoc, type PlanName } from "@/lib/types";
import { isRecord, pageArgs, readJson, requireObjectId } from "@/lib/validate";

/** A platform collection: codes belong to no organization, and only superadmins see them. */
type DiscountDoc = {
  _id: ObjectId;
  code: string;
  description: string;
  percentOff: number;
  /** Months the discount lasts after subscribing. Null means for as long as they subscribe. */
  months: number | null;
  /** Empty means every paid plan. */
  plans: PlanName[];
  maxRedemptions: number;
  redemptions: number;
  expiresAt: Date | null;
  active: boolean;
  createdBy: ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

/** One organization's use of a code. The terms are copied, so later edits do not change them. */
export type RedemptionDoc = Pick<DiscountDoc, "_id" | "code" | "percentOff" | "months" | "plans"> & {
  organizationId: ObjectId;
  codeId: ObjectId;
  /** True until a subscription has used it. */
  open: boolean;
  /** Set once a checkout offered this discount. From then on the use cannot be given back. */
  checkoutAt: Date | null;
  redeemedBy: ObjectId;
  redeemedAt: Date;
};

const CODE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
const MAX_REDEMPTIONS = 1_000_000;
const GUESSES = { limit: 10, windowMs: 10 * 60_000 };

const codes = (db: Db) => db.collection<DiscountDoc>("discountCodes");
const redemptions = (db: Db) => db.collection<RedemptionDoc>("discountRedemptions");

export async function ensureDiscountIndexes(db: Db): Promise<void> {
  await codes(db).createIndex({ code: 1 }, { unique: true });
  // An organization uses a code once, and holds one unused discount at a time.
  await redemptions(db).createIndex({ organizationId: 1, codeId: 1 }, { unique: true });
  await redemptions(db).createIndex({ organizationId: 1 }, { name: "one_open_discount", unique: true, partialFilterExpression: { open: true } });
}

// Superadmin

export function listDiscounts(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const { limit, cursor } = pageArgs(new URL(request.url));
    const rows = await codes(ctx.db).find(cursor ? { _id: { $lt: cursor } } : {}).sort({ _id: -1 }).limit(limit).toArray();
    return json({ items: rows.map(publicCode), nextCursor: rows.length === limit ? rows[rows.length - 1]?._id.toHexString() ?? null : null });
  });
}

export function createDiscount(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
    const code = normalizeCode(body.code);
    if (!CODE.test(code)) throw new HttpError(400, "A code needs 3 to 32 letters, numbers or hyphens", "VALIDATION_ERROR");
    const plans = Array.isArray(body.plans) ? body.plans : [];
    if (!plans.every((plan): plan is PlanName => typeof plan === "string" && isPlan(plan) && plan !== "free")) {
      throw new HttpError(400, "Choose paid plans", "VALIDATION_ERROR");
    }
    const now = new Date();
    const doc: DiscountDoc = {
      _id: new ObjectId(),
      code,
      description: description(body.description),
      percentOff: whole(body.percentOff, "Percent off", 100),
      months: body.months === null || body.months === undefined ? null : whole(body.months, "Months", 36),
      plans: [...new Set(plans)],
      maxRedemptions: whole(body.maxRedemptions, "Number of uses", MAX_REDEMPTIONS),
      redemptions: 0,
      expiresAt: expiry(body.expiresAt),
      active: true,
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await codes(ctx.db).insertOne(doc);
    } catch (error) {
      rethrowDuplicate(error, "That code already exists", "CODE_TAKEN");
    }
    await auditCode(ctx, actor.userId, "discount.create", null, doc);
    return json({ discount: publicCode(doc) }, 201);
  });
}

/** What a code gives never changes. Only how many times, until when, and whether it works. */
export function updateDiscount(request: Request, idParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
    const next: Partial<DiscountDoc> = {};
    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") throw new HttpError(400, "active must be true or false", "VALIDATION_ERROR");
      next.active = body.active;
    }
    if (body.maxRedemptions !== undefined) next.maxRedemptions = whole(body.maxRedemptions, "Number of uses", MAX_REDEMPTIONS);
    if (body.expiresAt !== undefined) next.expiresAt = expiry(body.expiresAt);
    if (body.description !== undefined) next.description = description(body.description);
    if (Object.keys(next).length === 0) throw new HttpError(400, "No changes", "VALIDATION_ERROR");

    const _id = requireObjectId(idParam, "INVALID_DISCOUNT_ID");
    const before = await codes(ctx.db).findOneAndUpdate({ _id }, { $set: { ...next, updatedAt: new Date() } });
    if (!before) throw new HttpError(404, "Discount code not found", "DISCOUNT_NOT_FOUND");
    const after = { ...before, ...next };
    await auditCode(ctx, actor.userId, "discount.update", before, after);
    return json({ discount: publicCode(after) });
  });
}

// Organizations

export function redeemDiscount(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "billing.manage", async (tenant) => {
      if (tenant.actor.type !== "user") throw new HttpError(403, "Sign in to manage billing", "USER_REQUIRED");
      if (!(await consume(`discount:${tenant.actor.userId}`, GUESSES.limit, GUESSES.windowMs)).ok) {
        throw new HttpError(429, "Too many codes tried. Wait ten minutes and try again.", "RATE_LIMITED");
      }
      const body = await readJson(request);
      const code = normalizeCode(isRecord(body) ? body.code : undefined);
      const account: BillingDoc & { pending?: { until: Date } } = await billingFor(ctx.db, tenant.orgId);
      if (account.stripeSubscriptionId) throw new HttpError(409, "Discount codes are for new subscriptions", "ALREADY_SUBSCRIBED");
      if (account.pending && account.pending.until > new Date()) {
        throw new HttpError(409, "A checkout is already open. Finish it, or wait an hour and try again.", "PENDING");
      }
      if (await openDiscount(ctx.db, tenant.orgId)) throw new HttpError(409, "Remove the current code first", "DISCOUNT_EXISTS");

      const now = new Date();
      // Count the use in the same step that checks the limit, so two people cannot both take the last one.
      const claimed = CODE.test(code) ? await codes(ctx.db).findOneAndUpdate(
        { code, active: true, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }], $expr: { $lt: ["$redemptions", "$maxRedemptions"] } },
        { $inc: { redemptions: 1 } },
      ) : null;
      // One answer for unknown, ended and used-up codes, so guessing teaches nothing.
      if (!claimed) throw new HttpError(404, "This code is not valid, or it has been used up", "DISCOUNT_INVALID");
      const doc: RedemptionDoc = {
        _id: new ObjectId(), organizationId: tenant.orgId, codeId: claimed._id, code, percentOff: claimed.percentOff, months: claimed.months,
        plans: claimed.plans, open: true, checkoutAt: null, redeemedBy: tenant.actor.userId, redeemedAt: now,
      };
      try {
        await redemptions(ctx.db).insertOne(doc);
      } catch (error) {
        await codes(ctx.db).updateOne({ _id: claimed._id }, { $inc: { redemptions: -1 } });
        rethrowDuplicate(error, "Your organization has already used this code", "DISCOUNT_USED");
      }
      await auditMutation(tenant, "discount.redeem", "discountCode", claimed._id.toHexString(), null, { code, percentOff: doc.percentOff });
      return json({ discount: publicDiscount(doc) }, 201);
    }),
  );
}

/** Gives the use back, unless a checkout has already offered the discount. */
export function removeDiscount(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "billing.manage", async (tenant) => {
      const removed = await redemptions(ctx.db).findOneAndDelete({ organizationId: tenant.orgId, open: true, checkoutAt: null });
      if (!removed) throw new HttpError(409, "There is no code to remove, or a checkout has used it", "DISCOUNT_LOCKED");
      await codes(ctx.db).updateOne({ _id: removed.codeId }, { $inc: { redemptions: -1 } });
      await auditMutation(tenant, "discount.remove", "discountCode", removed.codeId.toHexString(), { code: removed.code }, null);
      return json({ ok: true });
    }),
  );
}

export function openDiscount(db: Db, organizationId: ObjectId): Promise<RedemptionDoc | null> {
  return redemptions(db).findOne({ organizationId, open: true });
}

/** The discount to put on a checkout for this plan. Keeps it from being given back afterwards. */
export function discountForCheckout(db: Db, organizationId: ObjectId, plan: PlanName): Promise<RedemptionDoc | null> {
  return redemptions(db).findOneAndUpdate(
    { organizationId, open: true, $or: [{ plans: { $size: 0 } }, { plans: plan }] },
    { $set: { checkoutAt: new Date() } },
    { returnDocument: "after" },
  );
}

/** Called when a subscription starts: the discount has done its work and cannot be used again. */
export async function closeDiscount(db: Db, organizationId: ObjectId): Promise<void> {
  await redemptions(db).updateOne({ organizationId, open: true, checkoutAt: { $type: "date" } }, { $set: { open: false } });
}

export function publicDiscount(doc: RedemptionDoc | null) {
  return doc && { code: doc.code, percentOff: doc.percentOff, months: doc.months, plans: doc.plans, removable: doc.checkoutAt === null };
}

function publicCode(doc: DiscountDoc) {
  const { code, percentOff, months, plans, maxRedemptions, redemptions: used, active } = doc;
  const status = !active ? "off" : doc.expiresAt && doc.expiresAt <= new Date() ? "ended" : used >= maxRedemptions ? "used up" : "active";
  return {
    id: doc._id.toHexString(), code, description: doc.description, percentOff, months, plans, maxRedemptions, redemptions: used, active,
    expiresAt: iso(doc.expiresAt), createdAt: iso(doc.createdAt), status,
  };
}

function auditCode(ctx: { db: Db; request: Request; requestId: string }, userId: ObjectId, action: string, before: DiscountDoc | null, after: DiscountDoc) {
  return logAudit(ctx.db, {
    organizationId: null,
    actor: { userId: userId.toHexString(), type: "user" },
    action,
    resourceType: "discountCode",
    resourceId: after._id.toHexString(),
    before: before && publicCode(before),
    after: publicCode(after),
    metadata: requestMeta(ctx.request, ctx.requestId),
  });
}

const normalizeCode = (value: unknown): string => (typeof value === "string" ? value.trim().toUpperCase() : "");

function description(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length > 200) throw new HttpError(400, "The note is too long", "VALIDATION_ERROR");
  return text;
}

function whole(value: unknown, label: string, max: number): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max) return value;
  throw new HttpError(400, `${label} must be a whole number from 1 to ${max}`, "VALIDATION_ERROR");
}

function expiry(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  const date = typeof value === "string" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new HttpError(400, "The end date is not valid", "VALIDATION_ERROR");
  return date;
}
