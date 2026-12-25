import { mkdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError } from "@/lib/errors";
import { isDoorCountVersion } from "@/lib/features/video-processing/direction-count";
import { VideoCollections, isDuplicateKey } from "@/lib/features/video-processing/collections";
import type { Boundary } from "@/lib/features/video-processing/crossings/detect";
import { recordingIsComplete } from "@/lib/features/video-processing/ingestion/discover";
import { createProcessingJob, requeueFailedSegments, resumePipeline, type ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import { segmentWindows } from "@/lib/features/video-processing/segments";
import { StageIndex } from "@/lib/features/video-processing/stages";
import { defaultSnapshot, resolveSamplingFps, type PipelineSnapshot } from "@/lib/features/video-processing/snapshot";
import { probeVideo } from "@/lib/features/video-processing/video-file/probe";
import { registerVideoFile, sha256File, type VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { resolveLocalPath } from "@/lib/load-env";
import { PremisesCollections, type CameraDoc, type DetectionZone, type LocationDoc, type PipelineDoc } from "@/lib/modules/premises/documents";
import type { OrganizationDoc } from "@/lib/types";
import { settings } from "@/lib/settings";

export function videoStorageDir(): string {
  return resolveLocalPath(settings.videoStorageDir);
}

export function boundaryFromZones(zones: DetectionZone[]): Boundary | null {
  const line = zones.find((zone) => zone.kind === "line" && zone.points.length >= 2);
  const start = line?.points[0];
  const end = line?.points[1];
  if (!line || !start || !end) return null;
  return {
    line: { x1: start.x, y1: start.y, x2: end.x, y2: end.y },
    entryDirection: line.entryDirection ?? "positive",
  };
}

export async function saveAndRegisterVideo(
  db: Db,
  input: {
    organization: OrganizationDoc;
    camera: CameraDoc;
    location: LocationDoc;
    /** A received file. It is moved into storage. */
    received: string;
    byteSize: number;
    filename: string;
    sourceStart?: Date | null;
    fileLastModified?: Date | null;
    pipeline?: PipelineDoc | null;
    countOnly?: boolean;
    requestId?: string;
  },
): Promise<{ file: VideoFileDoc; created: boolean; jobs: ProcessingJobDoc[]; unsupported: boolean }> {
  const directory = path.join(videoStorageDir(), input.organization._id.toHexString(), input.camera._id.toHexString());
  await mkdir(directory, { recursive: true });
  const stored = path.join(directory, `${new ObjectId().toHexString()}${safeExtension(input.filename)}`);
  await rename(input.received, stored);
  const checksum = await sha256File(stored);
  const existing = await db.collection<VideoFileDoc>(VideoCollections.files).findOne({
    organizationId: input.organization._id,
    cameraId: input.camera._id,
    checksumSha256: checksum,
    status: { $ne: "deleted" },
  });
  if (existing) {
    await unlink(stored).catch(() => undefined);
    if (!input.countOnly && (existing.status ?? "ready") === "ready") {
      await queueVideoJobs(db, { ...input, file: existing, pipeline: input.pipeline ?? null });
    }
    const jobs = await jobsFor(db, existing.organizationId, existing._id);
    return { file: existing, created: false, jobs, unsupported: existing.status === "unsupported" };
  }

  const written = await stat(stored);
  if (!recordingIsComplete(input.byteSize, written.size)) {
    const file = await insertUnsupported(db, input, stored, checksum, "Recording is still being written");
    await db.collection<VideoFileDoc>(VideoCollections.files).updateOne({ _id: file._id }, { $set: { status: "incoming", unsupportedReason: "Recording is still being written" } });
    return { file: { ...file, status: "incoming" }, created: true, jobs: [], unsupported: false };
  }
  let probed: Awaited<ReturnType<typeof probeVideo>> | null = null;
  try {
    probed = await probeVideo(stored);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Video could not be read";
    const file = await insertUnsupported(db, input, stored, checksum, reason);
    return { file, created: true, jobs: [], unsupported: true };
  }
  const sourceStart = input.sourceStart ?? probed.creationTime ?? input.fileLastModified;
  if (!sourceStart) {
    await unlink(stored).catch(() => undefined);
    throw new HttpError(400, "sourceStart is required when the recording has no timestamp", "SOURCE_TIME_REQUIRED");
  }
  const registered = await registerVideoFile(db, {
    organizationId: input.organization._id,
    locationId: input.camera.locationId,
    cameraId: input.camera._id,
    path: stored,
    sourceStart,
    startFrom: input.sourceStart ? "given" : probed.creationTime ? "video" : "modified",
  });
  if (!registered.created && registered.file.storageKey !== stored) {
    await unlink(stored).catch(() => undefined);
  }
  const named = await rememberOriginalName(db, registered.file, registered.created, input.filename);
  const jobs = input.countOnly || named.status === "deleted" ? [] : await queueVideoJobs(db, {
    organization: input.organization,
    camera: input.camera,
    location: input.location,
    file: named,
    pipeline: input.pipeline ?? null,
    requestId: input.requestId,
  });
  return { file: named, created: registered.created, jobs, unsupported: false };
}

export async function queueVideoJobs(
  db: Db,
  input: {
    organization: OrganizationDoc;
    camera: CameraDoc;
    location: LocationDoc;
    file: VideoFileDoc;
    pipeline: PipelineDoc | null;
    pipelineVersion?: string;
    requestId?: string;
  },
): Promise<ProcessingJobDoc[]> {
  const boundary = boundaryFromZones(input.camera.zones);
  if (!boundary) return [];
  const duration = input.file.durationSeconds;
  if (duration === null || !(duration > 0)) return [];
  const samplingFps = resolveSamplingFps({
    cameraFps: input.camera.processing.fps,
    locationFps: input.location.configuration.samplingFps,
    organizationFps: input.organization.settings.samplingFps,
  });
  const identityEnabled = input.organization.settings.biometricProcessing === true;
  const snapshot = input.pipeline ? snapshotFromPipeline(input.pipeline, samplingFps, identityEnabled) : defaultSnapshot(samplingFps, identityEnabled);
  const version = input.pipelineVersion ?? input.pipeline?.versionLabel ?? snapshot.detection.providers[0]?.name ?? "standard-1";
  const windows = segmentWindows(duration, snapshot.segmentDurationSeconds, snapshot.overlapSeconds);
  const normalizeFirst = !input.file.normalizedKey && (
    input.file.normalization === "needed" || input.file.codec !== "h264" || path.extname(input.file.storageKey) !== ".mp4"
  );
  const shared = {
    organizationId: input.organization._id,
    videoFileId: input.file._id,
    pipelineVersion: version,
    samplingFps,
    boundary,
    snapshot,
    requestId: input.requestId,
  };
  if (normalizeFirst) {
    await stage(db, shared, {
      segmentIndex: StageIndex.normalize,
      segmentStartSeconds: 0,
      segmentEndSeconds: duration,
      kind: "normalize",
      emitEvents: false,
    });
  }
  for (const window of windows) {
    await stage(db, shared, {
      segmentIndex: window.index,
      segmentStartSeconds: window.start,
      segmentEndSeconds: window.end,
      kind: "extract",
      emitEvents: false,
    });
    await stage(db, shared, {
      segmentIndex: window.index,
      segmentStartSeconds: window.start,
      segmentEndSeconds: window.end,
      kind: "video",
      emitEvents: false,
    });
  }
  const fileLevel = [
    { kind: "consolidate" as const, segmentIndex: StageIndex.consolidate, emitEvents: true },
    { kind: "correlate" as const, segmentIndex: StageIndex.correlate, emitEvents: true },
    { kind: "review" as const, segmentIndex: StageIndex.review, emitEvents: false },
  ];
  for (const item of fileLevel) {
    await stage(db, shared, {
      segmentIndex: item.segmentIndex,
      segmentStartSeconds: 0,
      segmentEndSeconds: duration,
      kind: item.kind,
      emitEvents: item.emitEvents,
    });
  }
  const collection = db.collection<ProcessingJobDoc>(VideoCollections.jobs);
  const scope = { organizationId: shared.organizationId, videoFileId: shared.videoFileId, pipelineVersion: version };
  await requeueFailedSegments(db, scope.organizationId, scope.videoFileId, version);
  if (normalizeFirst) {
    await collection.updateOne({ ...scope, kind: "normalize", status: "blocked" }, { $set: { status: "queued" } });
  }
  await resumePipeline(db, scope.organizationId, scope.videoFileId, version);
  return collection.find(scope).toArray();
}

async function stage(
  db: Db,
  shared: {
    organizationId: OrganizationDoc["_id"];
    videoFileId: VideoFileDoc["_id"];
    pipelineVersion: string;
    samplingFps: number;
    boundary: Boundary;
    snapshot: PipelineSnapshot;
    requestId?: string;
  },
  job: {
    segmentIndex: number;
    segmentStartSeconds: number;
    segmentEndSeconds: number;
    kind: ProcessingJobDoc["kind"];
    emitEvents: boolean;
  },
): Promise<void> {
  await createProcessingJob(db, { ...shared, ...job, status: "blocked" });
}

export function publicVideo(file: VideoFileDoc, jobs: ProcessingJobDoc[]) {
  const count = jobs.filter((job) => job.kind === "direction-count")
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0];
  const directionCount = count ? {
    status: count.status,
    entered: count.result?.enteredCount ?? null,
    left: count.result?.leftCount ?? null,
    error: count.error,
    olderVersion: !isDoorCountVersion(count.pipelineVersion),
  } : null;
  return {
    id: file._id.toHexString(),
    organizationId: file.organizationId.toHexString(),
    locationId: file.locationId.toHexString(),
    cameraId: file.cameraId.toHexString(),
    checksumSha256: file.checksumSha256,
    byteSize: file.byteSize,
    sourceStart: file.sourceStart.toISOString(),
    sourceEnd: file.sourceEnd?.toISOString() ?? null,
    durationSeconds: file.durationSeconds,
    codec: file.codec,
    width: file.width,
    height: file.height,
    status: file.status ?? "ready",
    unsupportedReason: file.unsupportedReason ?? null,
    originalName: file.originalName ?? null,
    createdAt: file.createdAt.toISOString(),
    directionCount,
    jobs: jobs.filter((job) => job.kind !== "direction-count").map((job) => ({
      id: job._id.toHexString(),
      status: job.status,
      active: job.active,
      pipelineVersion: job.pipelineVersion,
      kind: job.kind ?? "video",
      segmentIndex: job.segmentIndex,
      samplingFps: job.samplingFps,
      result: job.result,
      error: job.error,
    })),
  };
}

async function jobsFor(db: Db, organizationId: ObjectId, videoFileId: ObjectId): Promise<ProcessingJobDoc[]> {
  return db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({ organizationId, videoFileId }).sort({ segmentIndex: 1 }).toArray();
}

async function rememberOriginalName(db: Db, file: VideoFileDoc, created: boolean, filename: string): Promise<VideoFileDoc> {
  if (!created || file.originalName) return file;
  const originalName = displayName(filename);
  await db.collection<VideoFileDoc>(VideoCollections.files).updateOne({ _id: file._id }, { $set: { originalName } });
  return { ...file, originalName };
}

function displayName(filename: string): string {
  const base = path.basename(filename).replace(/[\u0000-\u001f]/g, "").slice(0, 180);
  return base || "recording.mp4";
}

async function insertUnsupported(
  db: Db,
  input: { organization: OrganizationDoc; camera: CameraDoc; filename: string; sourceStart?: Date | null; fileLastModified?: Date | null },
  stored: string,
  checksum: string,
  reason: string,
): Promise<VideoFileDoc> {
  const now = new Date();
  const doc: VideoFileDoc = {
    _id: new ObjectId(),
    organizationId: input.organization._id,
    locationId: input.camera.locationId,
    cameraId: input.camera._id,
    checksumSha256: checksum,
    storageKey: stored,
    byteSize: 0,
    sourceStart: input.sourceStart ?? input.fileLastModified ?? now,
    sourceEnd: null,
    durationSeconds: null,
    codec: null,
    width: null,
    height: null,
    frameRate: null,
    immutable: true,
    status: "unsupported",
    unsupportedReason: reason,
    originalName: displayName(input.filename),
    createdAt: now,
  };
  try {
    const stat = await import("node:fs/promises").then((fs) => fs.stat(stored));
    doc.byteSize = stat.size;
  } catch {
    doc.byteSize = 0;
  }
  try {
    await db.collection<VideoFileDoc>(VideoCollections.files).insertOne(doc);
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const raced = await db.collection<VideoFileDoc>(VideoCollections.files).findOne({
      organizationId: input.organization._id,
      cameraId: input.camera._id,
      checksumSha256: checksum,
    });
    if (raced) return raced;
    throw error;
  }
  return doc;
}

function snapshotFromPipeline(pipeline: PipelineDoc, samplingFps: number, identityEnabled: boolean): PipelineSnapshot {
  const snapshot = defaultSnapshot(samplingFps, identityEnabled);
  const detection = pipeline.configuration.stages.find((stage) => stage.module === "person_detection");
  if (detection) {
    const names = detection.providers.length > 0 ? detection.providers : detection.provider ? [detection.provider] : [];
    if (names.length > 0) {
      snapshot.detection.providers = names.map((name) => ({ name, model: name }));
      snapshot.detection.strategy = detection.strategy === "primary_fallback" || detection.strategy === "ensemble" ? "primary_fallback" : detection.strategy === "parallel" ? "benchmark" : "single";
    }
  }
  const tracking = pipeline.configuration.stages.find((stage) => stage.module === "person_tracking");
  if (tracking?.provider === "bytetrack" || tracking?.provider === "iou") snapshot.tracking.provider = tracking.provider;
  const face = pipeline.configuration.stages.find((stage) => stage.module === "face_embedding" || stage.module === "identity_resolution");
  if (face?.provider && face.provider !== "none") snapshot.recognition.provider = face.provider;
  return snapshot;
}

function safeExtension(filename: string): string {
  const extension = path.extname(filename).toLowerCase();
  return extension === ".mp4" || extension === ".mov" ? extension : ".mp4";
}

export async function findCameraForOrg(db: Db, organizationId: ObjectId, cameraId: ObjectId): Promise<CameraDoc | null> {
  return db.collection<CameraDoc>(PremisesCollections.cameras).findOne({ _id: cameraId, organizationId });
}

export async function findLocationForOrg(db: Db, organizationId: ObjectId, locationId: ObjectId): Promise<LocationDoc | null> {
  return db.collection<LocationDoc>(PremisesCollections.locations).findOne({ _id: locationId, organizationId });
}

export async function activePipeline(db: Db, organizationId: ObjectId): Promise<PipelineDoc | null> {
  return db.collection<PipelineDoc>(PremisesCollections.pipelines).findOne({ organizationId, status: "active" });
}
