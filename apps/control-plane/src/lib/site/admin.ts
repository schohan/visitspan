import type { Db } from "mongodb";
import type { User } from "better-auth";
import { getMongoDb } from "@/lib/db-config";
import { json } from "@/lib/errors";
import { isSuperadmin, requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { isPlan } from "@/lib/modules/billing/seats";
import { tierLimits } from "@/lib/modules/rbac/seed";
import { activeUserClause, type UserDoc } from "@/lib/types";
import { loadSiteConfigSnapshot, type SiteConfigSnapshot } from "./config";
import { currentPlans } from "./prices";
import type { PlansConfig } from "./types";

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
  /** The plans in use: saved by a superadmin, or from plans.json. */
  plans: PlansConfig | null;
  /** Limits shown on the pricing page that differ from the limits the app enforces. */
  drift: PlanDrift[];
};

/**
 * Compares the seat and team limits shown on the pricing page with the tier
 * limits the app enforces. Saved pricing always matches. The file can differ.
 */
export async function planDrift(db: Db, plans: PlansConfig | null): Promise<PlanDrift[]> {
  const drift: PlanDrift[] = [];
  for (const plan of plans?.plans ?? []) {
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
  const plans = await currentPlans(db);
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
    plans,
    drift: await planDrift(db, plans),
  };
}

/** Used by the platform pages, which have a session but no API request context. */
export async function isSuperadminSession(user: User | null): Promise<boolean> {
  if (!user) return false;
  const db = await getMongoDb();
  const row = await db.collection<UserDoc>("users").findOne({
    $or: [{ authUserId: user.id }, { email: user.email.toLowerCase() }],
    ...activeUserClause(),
  });
  if (!row) return false;
  return isSuperadmin(db, row._id);
}

export function getSiteConfigReport(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    return json(await buildSiteConfigReport(ctx.db));
  });
}
