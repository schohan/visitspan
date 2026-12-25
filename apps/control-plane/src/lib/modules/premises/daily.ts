import { deliverUploadAlerts } from "./connections";
import type { Db, ObjectId } from "mongodb";
import type { ReportResult } from "@/lib/features/reporting-assistant/contracts";
import { runReport } from "@/lib/features/reporting-assistant/reports";
import { reportingWindow } from "@/lib/features/reporting-assistant/time";
import { runDailyRetention } from "@/lib/features/video-processing/retention/sweep";
import { json, safeErrorMessage } from "@/lib/errors";
import { logError } from "@/lib/log";
import { runTenant, withRequest } from "@/lib/middleware/tenant";
import { PremisesCollections, type LocationDoc } from "./documents";

type Summary = ReportResult & {
  _id: ObjectId;
  organizationId: ObjectId;
  from: Date;
  until: Date;
  timezone: string;
  generatedAt: Date;
};

// Keep only yesterday's snapshot for each property. Refresh to include late jobs.
export async function refreshDaily(db: Db, organizationId: ObjectId, now: Date) {
  const summaries = db.collection<Summary>("dailySummaries");
  const properties = db.collection<LocationDoc>(PremisesCollections.locations).find({ organizationId, status: "active" });
  const items = [];
  for await (const location of properties) {
    const window = reportingWindow("yesterday", location.timezone, now);
    if (!window) continue;
    const key = { _id: location._id, organizationId };
    let summary = await summaries.findOne(key);
    if (!summary || summary.from.getTime() !== window.from.getTime() || summary.timezone !== location.timezone ||
        now.getTime() - summary.generatedAt.getTime() >= 3600000) {
      const result = await runReport(db, organizationId, { ...window, metric: "movement", locationId: location._id });
      summary = { ...key, ...window, ...result, timezone: location.timezone, generatedAt: now };
      await summaries.replaceOne(key, summary, { upsert: true });
    }
    items.push({ ...summary, name: location.name, type: location.type ?? "other", capacity: location.configuration?.capacity ?? null });
  }
  return items;
}

export function dailyReports(request: Request, orgId: string) {
  return withRequest(request, ctx => runTenant(ctx, orgId, "analytics.view", async tenant => {
    const response = json({ items: await refreshDaily(ctx.db, tenant.orgId, new Date()) });
    response.headers.set("cache-control", "private, no-store");
    return response;
  }));
}

export function startDailyReports(db: Db) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const orgs = db.collection("organizations").find({ status: "active" }, { projection: { _id: 1 } });
      for await (const org of orgs) {
        try {
          await deliverUploadAlerts(db, org._id, new Date());
          await refreshDaily(db, org._id, new Date());
        } catch (error) {
          logError({ msg: "daily report refresh failed", organizationId: org._id.toHexString(), error: safeErrorMessage(error) });
        }
      }
      await runDailyRetention(db).catch((error: unknown) => logError({ msg: "retention failed", error: safeErrorMessage(error) }));
    } catch (error) {
      logError({ msg: "could not schedule daily reports", error: safeErrorMessage(error) });
    } finally {
      running = false;
    }
  }
  void tick();
  const timer = setInterval(tick, 15 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
