import type { Db } from "mongodb";
import type { User } from "better-auth";
import { getMongoDb } from "@/lib/db-config";
import { HttpError, json } from "@/lib/errors";
import { checkUserRateLimit } from "@/lib/middleware/rate-limit";
import { isSuperadmin, requireAuth, withRequest } from "@/lib/middleware/tenant";
import { isPlan } from "@/lib/modules/billing/seats";
import { tierLimits } from "@/lib/modules/rbac/seed";
import type { UserDoc } from "@/lib/types";
import { loadSiteConfigSnapshot, type SiteConfigSnapshot } from "./config";

export type PlanDrift = {
  planId: string;
  field: "seats" | "teams";
  shown: number;
  enforced: number;
};

export type SiteConfigReport = {
  dir: string;
  ok: boolean;
  files: {
    file: string;
    path: string;
    modifiedAt: string | null;
    stale: boolean;
    issues: { path: string; message: string }[];
  }[];
  site: SiteConfigSnapshot["site"]["value"];
  plans: SiteConfigSnapshot["plans"]["value"];
  /** Limits shown on the pricing page that differ from the limits the app enforces. */
  drift: PlanDrift[];
};

/**
 * Compares the seat and team limits shown on the pricing page with the tier
 * limits the app enforces. The page copy is editable. The enforced limits are
 * not, so a mismatch is worth a warning.
 */
export async function planDrift(db: Db, snapshot: SiteConfigSnapshot): Promise<PlanDrift[]> {
  const drift: PlanDrift[] = [];
  for (const plan of snapshot.plans.value?.plans ?? []) {
    if (!isPlan(plan.id)) continue;
    const enforced = await tierLimits(db, plan.id);
    if (plan.limits.seats !== enforced.maxSeats) {
      drift.push({ planId: plan.id, field: "seats", shown: plan.limits.seats, enforced: enforced.maxSeats });
    }
    if (plan.limits.teams !== enforced.maxTeams) {
      drift.push({ planId: plan.id, field: "teams", shown: plan.limits.teams, enforced: enforced.maxTeams });
    }
  }
  return drift;
}

export async function buildSiteConfigReport(db: Db): Promise<SiteConfigReport> {
  const snapshot = loadSiteConfigSnapshot();
  const files = [snapshot.site, snapshot.plans, snapshot.legal].map((status) => ({
    file: status.file,
    path: status.path,
    modifiedAt: status.modifiedAt,
    stale: status.stale,
    issues: status.issues.map(({ path, message }) => ({ path, message })),
  }));
  return {
    dir: snapshot.dir,
    ok: files.every((file) => file.issues.length === 0),
    files,
    site: snapshot.site.value,
    plans: snapshot.plans.value,
    drift: await planDrift(db, snapshot),
  };
}

/** Used by the superadmin page, which has a session but no API request context. */
export async function isSuperadminSession(user: User | null): Promise<boolean> {
  if (!user) return false;
  const db = await getMongoDb();
  const row = await db.collection<UserDoc>("users").findOne({
    $or: [{ authUserId: user.id }, { email: user.email.toLowerCase() }],
  });
  if (!row || row.deletedAt) return false;
  return isSuperadmin(db, row._id);
}

export function getSiteConfigReport(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    if (!(await isSuperadmin(ctx.db, actor.userId))) {
      throw new HttpError(403, "Superadmin required", "INSUFFICIENT_PERMISSION");
    }
    const limited = await checkUserRateLimit(actor.userId);
    if (!limited.ok) throw new HttpError(429, "Rate limit exceeded", "RATE_LIMITED");
    return json(await buildSiteConfigReport(ctx.db));
  });
}
