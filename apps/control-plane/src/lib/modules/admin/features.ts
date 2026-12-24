import type { Db, ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { findTenant } from "@/lib/modules/admin/find";
import { resolveFlag } from "@/lib/modules/flags/flags";
import type { OrganizationDoc } from "@/lib/types";
import { isRecord, readJson } from "@/lib/validate";

/** The features a superadmin can switch for one tenant. List one only once code reads its flag. */
export const FEATURES = [
  { key: "enableBillingCheckout", label: "Online checkout", description: "Administrators can buy and manage a plan on the Billing page. Needs Stripe test mode, so it does nothing in production yet." },
] as const;

const own = (orgId: ObjectId, key: string) => ({ key, scope: "org", scopeId: orgId.toHexString() });

export async function tenantFeatures(db: Db, org: OrganizationDoc) {
  return Promise.all(FEATURES.map(async (feature) => {
    const [row, standard] = await Promise.all([
      db.collection("systemConfig").findOne(own(org._id, feature.key)),
      resolveFlag(db, feature.key, null, org.plan),
    ]);
    // Null follows the plan, then the platform.
    return { ...feature, value: row ? row.value === true : null, standard: standard === true };
  }));
}

/** Turns one feature on or off for one tenant. Null goes back to the default. */
export function setTenantFeature(request: Request, orgIdParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const org = await findTenant(ctx.db, orgIdParam);
    const body = await readJson(request);
    const feature = isRecord(body) ? FEATURES.find((item) => item.key === body.key) : undefined;
    const value = isRecord(body) ? body.value : undefined;
    if (!feature) throw new HttpError(400, "Unknown feature", "VALIDATION_ERROR");
    if (value !== null && typeof value !== "boolean") throw new HttpError(400, "value must be true, false or null", "VALIDATION_ERROR");

    const config = ctx.db.collection("systemConfig");
    const key = own(org._id, feature.key);
    const now = new Date();
    const before = value === null
      ? await config.findOneAndDelete(key)
      : await config.findOneAndUpdate(key, { $set: { value, valueType: "boolean", updatedAt: now }, $setOnInsert: { createdAt: now } }, { upsert: true });
    const previous = before ? before.value === true : null;
    if (previous !== value) await logAudit(ctx.db, {
      organizationId: org._id,
      actor: { userId: actor.userId.toHexString(), type: "user" },
      action: "feature.set",
      resourceType: "systemConfig",
      resourceId: feature.key,
      before: { [feature.key]: previous ?? "default" },
      after: { [feature.key]: value ?? "default" },
      metadata: requestMeta(ctx.request, ctx.requestId),
    });
    return json({ features: await tenantFeatures(ctx.db, org) });
  });
}
