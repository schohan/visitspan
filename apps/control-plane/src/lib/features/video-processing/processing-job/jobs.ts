import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { isDuplicateKey, VideoCollections } from "@/lib/features/video-processing/collections";
import type { Boundary } from "@/lib/features/video-processing/crossings/detect";
import { assertBoundary } from "@/lib/features/video-processing/crossings/detect";
import type { PipelineSnapshot } from "@/lib/features/video-processing/snapshot";
import { findVideoFile } from "@/lib/features/video-processing/video-file/register";

export type JobStatus = "queued" | "running" | "completed" | "failed" | "blocked";
export type JobKind = "video" | "enroll" | "consolidate" | "extract" | "normalize" | "correlate" | "review" | "direction-count";

export type ProcessingJobDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  videoFileId: ObjectId;
  pipelineVersion: string;
  samplingFps: number;
  segmentIndex: number;
  segmentStartSeconds: number;
  segmentEndSeconds: number;
  boundary?: Boundary;
  maxVisitSeconds: number;
  status: JobStatus;
  active: boolean;
  attempt: number;
  /** Starts since the job was last queued by a person. The worker stops at three. */
  claims?: number;
  /** Held by the worker while the job runs. See docs/architecture/processing-plane.md. */
  leaseId?: string;
  leaseUntil?: Date;
  diagnosticsStage?: "prepare" | "detect" | "track" | "direction";
  /** When each stage of the last try began. */
  stageTimes?: Partial<Record<NonNullable<ProcessingJobDoc["diagnosticsStage"]>, Date>>;
  /** The host and process that ran the last try. */
  worker?: string;
  error: string | null;
  detectorName: string | null;
  detectorVersion: string | null;
  trackerName?: string | null;
  trackerVersion?: string | null;
  kind?: JobKind;
  emitEvents?: boolean;
  snapshot?: PipelineSnapshot;
  personId?: ObjectId | null;
  result: {
    frameCount: number;
    trackCount: number;
    crossingCount: number;
    eventCount: number;
    visitCount: number;
    enteredCount?: number;
    leftCount?: number;
  } | null;
  /** The web request that queued the job, so its log lines can be found in the worker's log. */
  requestId?: string;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
};

export type CreateProcessingJobInput = {
  organizationId: ObjectId;
  videoFileId: ObjectId;
  pipelineVersion: string;
  samplingFps: number;
  segmentIndex?: number;
  segmentStartSeconds?: number;
  segmentEndSeconds?: number;
  boundary?: Boundary;
  maxVisitSeconds?: number;
  kind?: JobKind;
  emitEvents?: boolean;
  snapshot?: PipelineSnapshot;
  status?: JobStatus;
  requestId?: string;
};

const jobs = () => VideoCollections.jobs;

function kindClause(job: ProcessingJobDoc): Record<string, unknown> {
  const kind = job.kind ?? "video";
  if (kind === "video") return { $or: [{ kind: "video" }, { kind: { $exists: false } }] };
  return { kind };
}

export async function createProcessingJob(db: Db, input: CreateProcessingJobInput): Promise<{ job: ProcessingJobDoc; created: boolean }> {
  if (!input.pipelineVersion.trim()) throw new Error("pipelineVersion is required");
  if (!(input.samplingFps > 0) || !Number.isFinite(input.samplingFps)) throw new Error("samplingFps must be a positive number");
  if (input.kind !== "direction-count") {
    if (!input.boundary) throw new Error("Boundary is required");
    assertBoundary(input.boundary);
  }
  const video = await findVideoFile(db, input.organizationId, input.videoFileId);
  if (!video) throw new Error("Video file not found");
  const segmentIndex = input.segmentIndex ?? 0;
  const segmentStartSeconds = input.segmentStartSeconds ?? 0;
  const segmentEndSeconds = input.segmentEndSeconds ?? video.durationSeconds;
  if (segmentEndSeconds === null) throw new Error("segmentEndSeconds is required when the video duration is unknown");
  if (!(segmentEndSeconds > segmentStartSeconds)) throw new Error("Segment window must be positive");
  const maxVisitSeconds = input.maxVisitSeconds ?? 16 * 60 * 60;
  if (!(maxVisitSeconds > 0)) throw new Error("maxVisitSeconds must be positive");

  const kind = input.kind ?? "video";
  const existing = await db.collection<ProcessingJobDoc>(jobs()).findOne({
    organizationId: input.organizationId,
    videoFileId: input.videoFileId,
    pipelineVersion: input.pipelineVersion,
    segmentIndex,
    kind,
  });
  if (existing) return { job: existing, created: false };

  const doc: ProcessingJobDoc = {
    _id: new ObjectId(),
    organizationId: input.organizationId,
    locationId: video.locationId,
    cameraId: video.cameraId,
    videoFileId: video._id,
    pipelineVersion: input.pipelineVersion,
    samplingFps: input.samplingFps,
    segmentIndex,
    segmentStartSeconds,
    segmentEndSeconds,
    ...(input.boundary ? { boundary: input.boundary } : {}),
    maxVisitSeconds,
    status: input.status ?? "queued",
    kind,
    emitEvents: input.emitEvents ?? true,
    ...(input.snapshot ? { snapshot: input.snapshot } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}),
    active: false,
    attempt: 0,
    error: null,
    detectorName: null,
    detectorVersion: null,
    result: null,
    createdAt: new Date(),
    startedAt: null,
    completedAt: null,
  };
  try {
    await db.collection<ProcessingJobDoc>(jobs()).insertOne(doc);
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const raced = await db.collection<ProcessingJobDoc>(jobs()).findOne({
      organizationId: input.organizationId,
      videoFileId: input.videoFileId,
      pipelineVersion: input.pipelineVersion,
      segmentIndex,
      kind,
    });
    if (!raced) throw error;
    return { job: raced, created: false };
  }
  return { job: doc, created: true };
}

export async function findProcessingJob(db: Db, jobId: ObjectId): Promise<ProcessingJobDoc | null> {
  return db.collection<ProcessingJobDoc>(jobs()).findOne({ _id: jobId });
}

export async function markJobRunning(db: Db, jobId: ObjectId): Promise<void> {
  await db.collection<ProcessingJobDoc>(jobs()).updateOne(
    { _id: jobId, status: { $in: ["queued", "failed"] } },
    { $set: { status: "running", startedAt: new Date(), error: null }, $inc: { attempt: 1 } },
  );
}

export async function completeJob(
  db: Db,
  job: ProcessingJobDoc,
  input: {
    detectorName: string;
    detectorVersion: string;
    trackerName?: string | null;
    trackerVersion?: string | null;
    result: NonNullable<ProcessingJobDoc["result"]>;
  },
): Promise<void> {
  const activeCount = await db.collection<ProcessingJobDoc>(jobs()).countDocuments({
    videoFileId: job.videoFileId,
    segmentIndex: job.segmentIndex,
    ...kindClause(job),
    active: true,
    _id: { $ne: job._id },
  });
  await db.collection<ProcessingJobDoc>(jobs()).updateOne(
    { _id: job._id },
    {
      $set: {
        status: "completed",
        active: activeCount === 0,
        error: null,
        detectorName: input.detectorName,
        detectorVersion: input.detectorVersion,
        trackerName: input.trackerName ?? job.trackerName ?? null,
        trackerVersion: input.trackerVersion ?? job.trackerVersion ?? null,
        result: input.result,
        completedAt: new Date(),
      },
    },
  );
}

export async function failJob(db: Db, jobId: ObjectId, error: string): Promise<void> {
  await db.collection<ProcessingJobDoc>(jobs()).updateOne(
    { _id: jobId },
    { $set: { status: "failed", active: false, error, completedAt: new Date() } },
  );
}

export async function releaseConsolidation(db: Db, job: ProcessingJobDoc): Promise<void> {
  await releaseNextStage(db, job);
}

export async function releaseNextStage(db: Db, job: ProcessingJobDoc): Promise<void> {
  const kind = job.kind ?? "video";
  const collection = db.collection<ProcessingJobDoc>(jobs());
  const base = {
    organizationId: job.organizationId,
    videoFileId: job.videoFileId,
    pipelineVersion: job.pipelineVersion,
  };
  if (kind === "normalize") {
    await collection.updateMany({ ...base, kind: "extract", status: "blocked" }, { $set: { status: "queued" } });
    return;
  }
  if (kind === "extract") {
    await collection.updateOne(
      { ...base, kind: "video", segmentIndex: job.segmentIndex, status: "blocked" },
      { $set: { status: "queued" } },
    );
    return;
  }
  if (kind === "video") {
    const pending = await collection.countDocuments({ ...base, segmentIndex: { $gte: 0 }, status: { $ne: "completed" } });
    if (pending === 0) {
      await collection.updateOne({ ...base, kind: "consolidate", status: "blocked" }, { $set: { status: "queued" } });
    }
    return;
  }
  if (kind === "consolidate") {
    await collection.updateOne({ ...base, kind: "correlate", status: "blocked" }, { $set: { status: "queued" } });
    return;
  }
  if (kind === "correlate") {
    await collection.updateOne({ ...base, kind: "review", status: "blocked" }, { $set: { status: "queued" } });
  }
}

export async function resumePipeline(db: Db, organizationId: ObjectId, videoFileId: ObjectId, pipelineVersion: string): Promise<void> {
  const collection = db.collection<ProcessingJobDoc>(jobs());
  const base = { organizationId, videoFileId, pipelineVersion };
  const all = await collection.find(base).toArray();
  const unfinished = (kind: JobKind) => all.some((job) => (job.kind ?? "video") === kind && job.status !== "completed");
  if (unfinished("normalize")) return;
  await collection.updateMany({ ...base, kind: "extract", status: "blocked" }, { $set: { status: "queued" } });
  for (const job of all) {
    if ((job.kind ?? "video") !== "video" || job.status !== "blocked") continue;
    const extract = all.find((item) => item.kind === "extract" && item.segmentIndex === job.segmentIndex);
    if (!extract || extract.status === "completed") {
      await collection.updateOne({ _id: job._id, status: "blocked" }, { $set: { status: "queued" } });
    }
  }
  const fresh = await collection.find(base).toArray();
  const segmentsOpen = fresh.some((job) => job.segmentIndex >= 0 && job.status !== "completed");
  if (!segmentsOpen) {
    await collection.updateOne({ ...base, kind: "consolidate", status: "blocked" }, { $set: { status: "queued" } });
  }
  if (fresh.some((job) => job.kind === "consolidate" && job.status === "completed")) {
    await collection.updateOne({ ...base, kind: "correlate", status: "blocked" }, { $set: { status: "queued" } });
  }
  if (fresh.some((job) => job.kind === "correlate" && job.status === "completed")) {
    await collection.updateOne({ ...base, kind: "review", status: "blocked" }, { $set: { status: "queued" } });
  }
}

/** Null when the job is no longer failed, so two people cannot queue it twice. */
export async function requeueFailedJob(db: Db, job: Pick<ProcessingJobDoc, "_id" | "organizationId">, requestId?: string): Promise<ProcessingJobDoc | null> {
  return db.collection<ProcessingJobDoc>(jobs()).findOneAndUpdate(
    { _id: job._id, organizationId: job.organizationId, status: "failed" },
    {
      $set: { status: "queued", error: null, startedAt: null, completedAt: null, result: null, claims: 0, ...(requestId ? { requestId } : {}) },
      $unset: { diagnosticsStage: "", stageTimes: "" },
    },
    { returnDocument: "after" },
  );
}

/** Its worker stopped renewing it. The next free worker takes it. Matches `_abandoned` in jobs.py. */
export function jobIsStalled(job: ProcessingJobDoc, now: Date): boolean {
  return job.status === "running" && (!job.leaseUntil || job.leaseUntil < now);
}

export async function requeueFailedSegments(db: Db, organizationId: ObjectId, videoFileId: ObjectId, pipelineVersion: string): Promise<number> {
  const result = await db.collection<ProcessingJobDoc>(jobs()).updateMany(
    { organizationId, videoFileId, pipelineVersion, status: "failed" },
    { $set: { status: "queued", error: null, completedAt: null, claims: 0 } },
  );
  return result.modifiedCount;
}

export async function activateProcessingJob(db: Db, organizationId: ObjectId, jobId: ObjectId): Promise<void> {
  const job = await db.collection<ProcessingJobDoc>(jobs()).findOne({ _id: jobId, organizationId });
  if (!job) throw new Error("Processing job not found");
  if (job.status !== "completed") throw new Error("Only a completed job can be activated");
  await db.collection<ProcessingJobDoc>(jobs()).updateMany(
    {
      organizationId,
      videoFileId: job.videoFileId,
      segmentIndex: job.segmentIndex,
      ...kindClause(job),
      _id: { $ne: jobId },
    },
    { $set: { active: false } },
  );
  await db.collection<ProcessingJobDoc>(jobs()).updateOne({ _id: jobId }, { $set: { active: true } });
}
