import { HttpError, json } from "@/lib/errors";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { isPlan } from "@/lib/modules/billing/seats";
import { tierLimits } from "@/lib/modules/rbac/seed";
import { PRICING_KEY, currentPlans } from "@/lib/site/prices";
import { parsePlansConfig } from "@/lib/site/validate";
import { iso } from "@/lib/types";
import { readJson } from "@/lib/validate";

const PLAN_COUNT = 4;

export function getPricing(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const row = await ctx.db.collection("systemConfig").findOne(PRICING_KEY);
    return json({ pricing: await currentPlans(ctx.db), savedAt: iso(row?.updatedAt) });
  });
}

export function savePricing(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const { value, issues } = parsePlansConfig(await readJson(request));
    if (!value) throw new HttpError(400, `${issues[0]?.path} ${issues[0]?.message}`, "VALIDATION_ERROR");
    if (value.plans.length !== PLAN_COUNT) throw new HttpError(400, "Send all four plans", "VALIDATION_ERROR");
    for (const plan of value.plans) {
      if (!isPlan(plan.id)) throw new HttpError(400, `Unknown plan ${plan.id}`, "VALIDATION_ERROR");
      // Always show the limits the app enforces.
      const limits = await tierLimits(ctx.db, plan.id);
      plan.limits = { seats: limits.maxSeats, teams: limits.maxTeams };
    }
    const before = await currentPlans(ctx.db);
    const updatedAt = new Date();
    await ctx.db.collection("systemConfig").updateOne(
      PRICING_KEY,
      { $set: { value, valueType: "json", updatedAt }, $setOnInsert: { createdAt: updatedAt } },
      { upsert: true },
    );
    await logAudit(ctx.db, {
      organizationId: null,
      actor: { userId: actor.userId.toHexString(), type: "user" },
      action: "pricing.update",
      resourceType: "systemConfig",
      resourceId: PRICING_KEY.key,
      before,
      after: value,
      metadata: requestMeta(ctx.request, ctx.requestId),
    });
    return json({ pricing: value, savedAt: iso(updatedAt) });
  });
}
