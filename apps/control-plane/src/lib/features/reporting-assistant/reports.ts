import type { Db, ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { recordingGaps } from "@/lib/modules/premises/coverage";
import { PremisesCollections, type CameraDoc } from "@/lib/modules/premises/documents";
import type { ReportQuery, ReportResult } from "./contracts";

type File = Pick<VideoFileDoc, "_id" | "cameraId" | "sourceStart" | "sourceEnd"> & { sourceEnd: Date };
type Job = Pick<ProcessingJobDoc, "_id" | "videoFileId" | "kind" | "result">;

export async function runReport(db: Db, organizationId: ObjectId, query: ReportQuery): Promise<ReportResult> {
  const scope = { organizationId, ...(query.locationId ? { locationId: query.locationId } : {}) };
  const window = { $gte: query.from, $lt: query.until };
  const longVisits = query.metric === "longVisits";
  const roles: CameraDoc["role"][] = query.metric === "entries" ? ["entrance", "combined"]
    : query.metric === "exits" ? ["exit", "combined"] : ["entrance", "exit", "combined"];
  const [files, cameras] = await Promise.all([
    db.collection<File>(VideoCollections.files).find({
      ...scope, status: { $in: ["ready", null] },
      sourceStart: { $lt: query.until }, sourceEnd: { $gt: query.from },
    }, { projection: { cameraId: 1, sourceStart: 1, sourceEnd: 1 }, maxTimeMS: 5000 }).toArray(),
    db.collection<CameraDoc>(PremisesCollections.cameras).find(
      { ...scope, status: "active", role: { $in: roles } }, { projection: { _id: 1 }, maxTimeMS: 5000 },
    ).toArray(),
  ]);
  const jobs = files.length ? await db.collection<Job>(VideoCollections.jobs).find({
    organizationId, videoFileId: { $in: files.map((file) => file._id) }, status: "completed",
    kind: longVisits ? "correlate" : { $in: ["direction-count", "consolidate"] },
  }, { projection: { videoFileId: 1, kind: 1, result: 1 }, maxTimeMS: 5000 })
    .sort({ createdAt: -1, _id: -1 }).toArray() : [];

  const latest = new Map<string, Job>();
  const superseded: ObjectId[] = [];
  for (const job of jobs) {
    const key = job.videoFileId.toHexString() + ":" + job.kind;
    if (latest.has(key)) superseded.push(job._id);
    else latest.set(key, job);
  }
  const selectedJobs = [...latest.values()];
  const processedFiles = new Set(selectedJobs.filter((job) => job.kind !== "direction-count").map((job) => job.videoFileId.toHexString()));
  const latestRun = superseded.length ? { processingJobId: { $nin: superseded } } : {};
  const counts: ReportResult["counts"] = {};
  if (longVisits) {
    counts.completedVisits = await db.collection(VideoCollections.visits).countDocuments({
      ...scope, ...latestRun, status: { $in: ["closed", "manually_corrected"] }, exitTimestamp: window,
      durationSeconds: query.inclusive ? { $gte: query.thresholdSeconds } : { $gt: query.thresholdSeconds },
    }, { maxTimeMS: 5000 });
  } else {
    const directionsByFile = new Map<string, Job>();
    for (const job of selectedJobs) {
      if (job.kind !== "direction-count") continue;
      const key = job.videoFileId.toHexString();
      directionsByFile.set(key, job);
      processedFiles.delete(key);
    }

    const chosen = [...directionsByFile.values()];
    const [events, passages] = await Promise.all([
      db.collection(VideoCollections.events).aggregate<{ _id: "entered" | "exited"; count: number }>([
        { $match: {
          ...scope, ...latestRun, sourceTimestamp: window, eventType: { $in: ["entered", "exited"] },
          ...(chosen.length ? { videoFileId: { $nin: chosen.map((job) => job.videoFileId) } } : {}),
        } },
        { $group: { _id: "$eventType", count: { $sum: 1 } } },
      ], { maxTimeMS: 5000 }).toArray(),
      chosen.length ? db.collection(VideoCollections.crossings).aggregate<{
        _id: ObjectId; total: number; entries: number; exits: number;
      }>([
        { $match: {
          organizationId, processingJobId: { $in: chosen.map((job) => job._id) },
          sourceTimestamp: { $type: "date" }, direction: { $in: ["entry", "exit"] },
        } },
        { $set: { inWindow: { $and: [
          { $gte: ["$sourceTimestamp", query.from] }, { $lt: ["$sourceTimestamp", query.until] },
        ] } } },
        { $group: {
          _id: "$processingJobId", total: { $sum: 1 },
          entries: { $sum: { $cond: [{ $and: ["$inWindow", { $eq: ["$direction", "entry"] }] }, 1, 0] } },
          exits: { $sum: { $cond: [{ $and: ["$inWindow", { $eq: ["$direction", "exit"] }] }, 1, 0] } },
        } },
      ], { maxTimeMS: 5000 }).toArray() : [],
    ]);

    let entries = events.find((row) => row._id === "entered")?.count ?? 0;
    let exits = events.find((row) => row._id === "exited")?.count ?? 0;
    const passagesByJob = new Map(passages.map((row) => [row._id.toHexString(), row]));
    for (const file of files) {
      const key = file._id.toHexString();
      const job = directionsByFile.get(key);
      if (!job) continue;
      const timed = passagesByJob.get(job._id.toHexString());
      const wholeEntries = job.result?.enteredCount;
      const wholeExits = job.result?.leftCount;
      const hasTotals = typeof wholeEntries === "number" && typeof wholeExits === "number";
      if (hasTotals && (timed?.total ?? 0) === wholeEntries + wholeExits) {
        processedFiles.add(key);
        entries += timed?.entries ?? 0;
        exits += timed?.exits ?? 0;
      } else if (hasTotals && file.sourceStart >= query.from && file.sourceEnd <= query.until) {
        // Older direction runs only recorded whole-file totals.
        processedFiles.add(key);
        entries += wholeEntries;
        exits += wholeExits;
      } else {
        entries += timed?.entries ?? 0;
        exits += timed?.exits ?? 0;
      }
    }
    if (query.metric !== "exits") counts.entries = entries;
    if (query.metric !== "entries") counts.exits = exits;
  }

  const rangesByCamera = new Map<string, Array<{ start: Date; end: Date }>>();
  for (const file of files) {
    if (!processedFiles.has(file._id.toHexString())) continue;
    const key = file.cameraId.toHexString();
    const ranges = rangesByCamera.get(key) ?? [];
    ranges.push({ start: file.sourceStart, end: file.sourceEnd });
    rangesByCamera.set(key, ranges);
  }
  const complete = cameras.length > 0 && cameras.every((camera) =>
    recordingGaps(query.from, query.until, rangesByCamera.get(camera._id.toHexString()) ?? []).length === 0,
  );
  const observed = Object.values(counts).some((count) => count > 0);
  return { counts, coverage: complete ? "complete" : rangesByCamera.size || observed ? "partial" : "unavailable" };
}
