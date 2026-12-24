import type { Db, ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { CameraRole } from "@/lib/modules/premises/documents";
import { countPassages, coverageOf, DOOR_ROLES, findFootage } from "@/lib/modules/premises/traffic";
import type { ReportQuery, ReportResult } from "./contracts";

export async function runReport(db: Db, organizationId: ObjectId, query: ReportQuery): Promise<ReportResult> {
  if (query.metric === "longVisits") return longVisits(db, organizationId, query);
  const roles: CameraRole[] = query.metric === "entries" ? ["entrance", "combined"]
    : query.metric === "exits" ? ["exit", "combined"] : DOOR_ROLES;
  const footage = await findFootage(db, organizationId, query, roles, ["direction-count", "consolidate"]);
  const { entries, exits, processed } = await countPassages(db, footage);
  const counts = { ...(query.metric !== "exits" ? { entries } : {}), ...(query.metric !== "entries" ? { exits } : {}) };
  return { counts, coverage: coverageOf(footage, processed, Object.values(counts).some((count) => count > 0)).state };
}

async function longVisits(db: Db, organizationId: ObjectId, query: ReportQuery): Promise<ReportResult> {
  const footage = await findFootage(db, organizationId, query, DOOR_ROLES, ["correlate"]);
  const completedVisits = await db.collection(VideoCollections.visits).countDocuments({
    ...footage.scope,
    ...(footage.superseded.length ? { processingJobId: { $nin: footage.superseded } } : {}),
    status: { $in: ["closed", "manually_corrected"] }, exitTimestamp: { $gte: query.from, $lt: query.until },
    durationSeconds: query.inclusive ? { $gte: query.thresholdSeconds } : { $gt: query.thresholdSeconds },
  }, { maxTimeMS: 5000 });
  const processed = new Set(footage.jobs.map((job) => job.videoFileId.toHexString()));
  return { counts: { completedVisits }, coverage: coverageOf(footage, processed, completedVisits > 0).state };
}
