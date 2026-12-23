import path from "node:path";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { DetectorBox, PersonDetector } from "@/lib/features/video-processing/detection/provider";
import { detectCrossings, insertCrossings, type CrossingDoc } from "@/lib/features/video-processing/crossings/detect";
import { insertFrameIndex, listFrameIndex, sampleVideo, type FrameIndexDoc } from "@/lib/features/video-processing/frame-index/sample";
import { normalizeVideo, normalizedPath } from "@/lib/features/video-processing/ingestion/normalize";
import { ensureVideoProcessingIndexes } from "@/lib/features/video-processing/indexes";
import { resolveLocalPath } from "@/lib/load-env";
import { logError, logInfo } from "@/lib/log";
import { dedupeEvents } from "@/lib/features/video-processing/person-event/dedupe";
import type { IdentityStatus } from "@/lib/features/video-processing/person-event/events";
import { eventsFromCrossings, insertPersonEvents, type PersonEventDoc } from "@/lib/features/video-processing/person-event/events";
import { claimNextJob, completeJob, failJob, findProcessingJob, markJobRunning, releaseNextStage, type JobKind, type ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import { reviewFindings } from "@/lib/features/video-processing/review/findings";
import { mergeSegmentTracks } from "@/lib/features/video-processing/segments";
import { associateTracks, insertTracks, type Detection, type TrackDoc, type TrackPath } from "@/lib/features/video-processing/tracks/associate";
import { findVideoFile, type VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { correlateVisits, insertVisits, type VisitDoc, type VisitEvent } from "@/lib/features/video-processing/visit/correlate";
import { settings } from "@/lib/settings";

export async function runVideoWorker(db: Db, detector: PersonDetector | null): Promise<void> {
  if (process.env.VIDEO_PROCESSING !== "1" || !detector) return;
  await ensureVideoProcessingIndexes(db);
  for (;;) {
    const job = await claimNextJob(db);
    if (!job) return;
    await runProcessingJob(db, job._id, detector);
  }
}

export async function runProcessingJob(
  db: Db,
  jobId: ObjectId,
  detector: PersonDetector | null,
  options?: { artifactRoot?: string; detectors?: Record<string, PersonDetector>; onFaceStage?: () => void },
): Promise<void> {
  await ensureVideoProcessingIndexes(db);
  let job = await findProcessingJob(db, jobId);
  if (!job) throw new Error("Processing job not found");
  if (job.status === "completed") return;
  if (job.status === "queued" || job.status === "failed") {
    await markJobRunning(db, jobId);
    job = await findProcessingJob(db, jobId);
  }
  if (!job || job.status !== "running") throw new Error("Processing job cannot run");
  const current = job;

  try {
    await clearDerived(db, jobId);
    const kind = current.kind ?? "video";
    if (kind === "normalize") {
      await runNormalize(db, current);
      return;
    }
    if (kind === "extract") {
      await runExtract(db, current, options?.artifactRoot);
      return;
    }
    if (kind === "consolidate") {
      await writeEvents(db, current, await mergedTracks(db, current), "consolidate", "1");
      return;
    }
    if (kind === "correlate") {
      await writeVisits(db, current);
      return;
    }
    if (kind === "review") {
      await writeFindings(db, current);
      return;
    }
    if (kind !== "video") throw new Error(`Unknown job kind ${kind}`);
    await runInference(db, current, detector, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Video processing failed";
    await clearDerived(db, jobId);
    await failJob(db, jobId, message);
    logError({ msg: "video job failed", jobId: jobId.toHexString(), error: message });
    throw error;
  }
}

async function runNormalize(db: Db, job: ProcessingJobDoc): Promise<void> {
  const video = await findVideoFile(db, job.organizationId, job.videoFileId);
  if (!video) throw new Error("Video file not found");
  const inputPath = resolveLocalPath(video.storageKey);
  const outputPath = normalizedPath(inputPath);
  const normalized = await normalizeVideo({ inputPath, outputPath, sourceStart: video.sourceStart });
  await db.collection<VideoFileDoc>(VideoCollections.files).updateOne(
    { _id: video._id },
    {
      $set: {
        normalizedKey: normalized.normalized ? normalized.outputPath : null,
        codec: normalized.probe.codec,
        width: normalized.probe.width,
        height: normalized.probe.height,
        durationSeconds: normalized.probe.durationSeconds,
        frameRate: normalized.probe.frameRate,
        rotation: normalized.probe.rotation ?? 0,
        normalization: "ready",
        status: "ready",
      },
    },
  );
  await completeJob(db, job, {
    detectorName: "normalize",
    detectorVersion: "1",
    result: emptyResult(),
  });
  await releaseNextStage(db, job);
  logInfo({ msg: "normalize job completed", jobId: job._id.toHexString() });
}

async function runExtract(db: Db, job: ProcessingJobDoc, artifactRoot?: string): Promise<void> {
  const video = await findVideoFile(db, job.organizationId, job.videoFileId);
  if (!video) throw new Error("Video file not found");
  const outputDir = path.join(artifactRoot ?? defaultArtifactRoot(), job._id.toHexString());
  const sampled = await sampleVideo({
    inputPath: resolveLocalPath(video.normalizedKey || video.storageKey),
    outputDir,
    samplingFps: job.samplingFps,
    segmentStartSeconds: job.segmentStartSeconds,
    segmentEndSeconds: job.segmentEndSeconds,
    sourceStart: video.sourceStart,
  });
  const frames: FrameIndexDoc[] = sampled.map((frame) => ({
    ...frame,
    _id: new ObjectId(),
    organizationId: job.organizationId,
    locationId: job.locationId,
    cameraId: job.cameraId,
    videoFileId: job.videoFileId,
    processingJobId: job._id,
    pipelineVersion: job.pipelineVersion,
  }));
  await insertFrameIndex(db, frames);
  await completeJob(db, job, {
    detectorName: "extract",
    detectorVersion: "1",
    result: { ...emptyResult(), frameCount: frames.length },
  });
  await releaseNextStage(db, job);
  logInfo({ msg: "extract job completed", jobId: job._id.toHexString(), frames: frames.length });
}

async function runInference(
  db: Db,
  current: ProcessingJobDoc,
  detector: PersonDetector | null,
  options?: { detectors?: Record<string, PersonDetector>; onFaceStage?: () => void },
): Promise<void> {
  const frames = await framesForSegment(db, current);
  const selected = selectDetector(current, detector, options?.detectors);
  if (current.snapshot?.identityEnabled) options?.onFaceStage?.();
  const detections = await collectDetections(selected, frames);
  const paths = associateTracks(detections);
  const now = new Date();
  const tracksOnly = paths.map((track) => trackDocument(current, track, now));
  await insertTracks(db, tracksOnly);
  await completeJob(db, current, {
    detectorName: selected.name,
    detectorVersion: selected.modelVersion,
    trackerName: current.snapshot?.tracking.provider ?? "iou",
    trackerVersion: "1",
    result: { ...emptyResult(), frameCount: frames.length, trackCount: tracksOnly.length },
  });
  await releaseNextStage(db, current);
  logInfo({ msg: "inference job completed", jobId: current._id.toHexString(), tracks: tracksOnly.length });
}

async function framesForSegment(db: Db, job: ProcessingJobDoc): Promise<FrameIndexDoc[]> {
  const extract = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).findOne({
    organizationId: job.organizationId,
    videoFileId: job.videoFileId,
    pipelineVersion: job.pipelineVersion,
    segmentIndex: job.segmentIndex,
    kind: "extract",
    status: "completed",
  });
  if (!extract) throw new Error("Frame index is not ready");
  const frames = await listFrameIndex(db, extract._id);
  if (frames.length === 0) throw new Error("Frame index is empty");
  return frames;
}

async function writeEvents(
  db: Db,
  current: ProcessingJobDoc,
  paths: TrackPath[],
  detectorName: string,
  detectorVersion: string,
): Promise<void> {
  const now = new Date();
  if (!current.boundary) throw new Error("Boundary is required");
  const crossingDrafts = detectCrossings(paths, current.boundary);
  const eventDrafts = dedupeEvents(eventsFromCrossings(crossingDrafts));
  const events: PersonEventDoc[] = eventDrafts.map((draft) => ({
    _id: new ObjectId(),
    organizationId: current.organizationId,
    locationId: current.locationId,
    cameraId: current.cameraId,
    videoFileId: current.videoFileId,
    processingJobId: current._id,
    pipelineVersion: current.pipelineVersion,
    personId: draft.personId ? new ObjectId(draft.personId) : null,
    trackKey: draft.trackKey,
    linkKey: draft.linkKey,
    identityStatus: identityStatusFor(current, draft.identityStatus),
    eventType: draft.eventType,
    sourceTimestamp: draft.sourceTimestamp,
    confidence: draft.confidence,
    reviewStatus: identityStatusFor(current, draft.identityStatus) === "pending_review" ? "pending_review" : "unreviewed",
    createdAt: now,
  }));
  const tracks: TrackDoc[] = paths.map((track) => trackDocument(current, track, now));
  const crossings: CrossingDoc[] = crossingDrafts.map((crossing) => ({
    ...crossing,
    _id: new ObjectId(),
    organizationId: current.organizationId,
    locationId: current.locationId,
    cameraId: current.cameraId,
    videoFileId: current.videoFileId,
    processingJobId: current._id,
    pipelineVersion: current.pipelineVersion,
  }));
  await insertTracks(db, tracks);
  await insertCrossings(db, crossings);
  await insertPersonEvents(db, events);
  await completeJob(db, current, {
    detectorName,
    detectorVersion,
    result: { ...emptyResult(), trackCount: tracks.length, crossingCount: crossings.length, eventCount: events.length },
  });
  await releaseNextStage(db, current);
  logInfo({ msg: "consolidate job completed", jobId: current._id.toHexString(), events: events.length });
}

async function writeVisits(db: Db, current: ProcessingJobDoc): Promise<void> {
  const consolidate = await siblingJob(db, current, "consolidate");
  if (!consolidate) throw new Error("Consolidated events are not ready");
  const stored = await db.collection<PersonEventDoc>(VideoCollections.events).find({ processingJobId: consolidate._id }).toArray();
  const visitEvents = await locationEvents(db, current, stored);
  const visitDrafts = correlateVisits(visitEvents, current.maxVisitSeconds);
  const now = new Date();
  const visits: VisitDoc[] = visitDrafts.map((draft) => ({
    _id: new ObjectId(),
    organizationId: current.organizationId,
    locationId: new ObjectId(draft.locationId),
    processingJobId: current._id,
    pipelineVersion: current.pipelineVersion,
    personId: draft.personId ? new ObjectId(draft.personId) : null,
    entryEventId: draft.entryEventId ? new ObjectId(draft.entryEventId) : null,
    exitEventId: draft.exitEventId ? new ObjectId(draft.exitEventId) : null,
    entryTimestamp: draft.entryTimestamp,
    exitTimestamp: draft.exitTimestamp,
    durationSeconds: draft.durationSeconds,
    status: draft.status,
    confidence: draft.confidence,
    createdAt: now,
  }));
  await db.collection(VideoCollections.visits).deleteMany({
    organizationId: current.organizationId,
    locationId: current.locationId,
    pipelineVersion: current.pipelineVersion,
    status: { $ne: "manually_corrected" },
  });
  await insertVisits(db, visits);
  await completeJob(db, current, {
    detectorName: "correlate",
    detectorVersion: "1",
    result: { ...emptyResult(), eventCount: stored.length, visitCount: visits.length },
  });
  await releaseNextStage(db, current);
  logInfo({ msg: "correlate job completed", jobId: current._id.toHexString(), visits: visits.length });
}

async function writeFindings(db: Db, current: ProcessingJobDoc): Promise<void> {
  const correlate = await siblingJob(db, current, "correlate");
  const consolidate = await siblingJob(db, current, "consolidate");
  const visits = correlate
    ? await db.collection<VisitDoc>(VideoCollections.visits).find({ processingJobId: correlate._id }).toArray()
    : [];
  const events = consolidate
    ? await db.collection<PersonEventDoc>(VideoCollections.events).find({ processingJobId: consolidate._id }).toArray()
    : [];
  const now = new Date();
  const findings = reviewFindings(visits, events).map((finding) => ({
    _id: new ObjectId(),
    organizationId: current.organizationId,
    locationId: current.locationId,
    processingJobId: current._id,
    pipelineVersion: current.pipelineVersion,
    visitId: finding.visitId ? new ObjectId(finding.visitId) : null,
    eventId: finding.eventId ? new ObjectId(finding.eventId) : null,
    kind: finding.kind,
    reason: finding.reason,
    createdAt: now,
  }));
  if (findings.length > 0) await db.collection(VideoCollections.findings).insertMany(findings);
  await completeJob(db, current, {
    detectorName: "review",
    detectorVersion: "1",
    result: emptyResult(),
  });
  logInfo({ msg: "review job completed", jobId: current._id.toHexString(), findings: findings.length });
}

async function siblingJob(db: Db, job: ProcessingJobDoc, kind: JobKind): Promise<ProcessingJobDoc | null> {
  return db.collection<ProcessingJobDoc>(VideoCollections.jobs).findOne({
    organizationId: job.organizationId,
    videoFileId: job.videoFileId,
    pipelineVersion: job.pipelineVersion,
    kind,
    status: "completed",
  });
}

function emptyResult(): NonNullable<ProcessingJobDoc["result"]> {
  return { frameCount: 0, trackCount: 0, crossingCount: 0, eventCount: 0, visitCount: 0 };
}

function defaultArtifactRoot(): string {
  return resolveLocalPath(settings.videoArtifactDir);
}

function selectDetector(
  job: ProcessingJobDoc,
  fallback: PersonDetector | null,
  registry: Record<string, PersonDetector> | undefined,
): PersonDetector {
  const named = job.snapshot?.detection.providers ?? [];
  if (named.length === 0) {
    if (!fallback) throw new Error("No detector configured");
    return fallback;
  }
  const resolved = named.map((item) => {
    const found = registry?.[item.name] ?? (fallback?.name === item.name ? fallback : null);
    if (!found) throw new Error(`Detector ${item.name} is not registered`);
    return found;
  });
  const strategy = job.snapshot?.detection.strategy ?? "single";
  if (strategy === "primary_fallback") return fallbackDetector(resolved);
  if (strategy === "benchmark") return benchmarkDetector(resolved);
  return resolved[0] ?? failDetector();
}

function failDetector(): never {
  throw new Error("No detector configured");
}

function fallbackDetector(providers: PersonDetector[]): PersonDetector {
  const primary = providers[0];
  if (!primary) throw new Error("No detector configured");
  return {
    name: primary.name,
    modelVersion: primary.modelVersion,
    async detect(frame) {
      let last: unknown = null;
      for (const provider of providers) {
        try {
          return await provider.detect(frame);
        } catch (error) {
          last = error;
        }
      }
      throw last instanceof Error ? last : new Error("Every detector failed");
    },
  };
}

function benchmarkDetector(providers: PersonDetector[]): PersonDetector {
  return {
    name: providers.map((provider) => provider.name).join("+"),
    modelVersion: providers.map((provider) => provider.modelVersion).join("+"),
    async detect(frame) {
      const boxes = [];
      for (const provider of providers) boxes.push(...(await provider.detect(frame)));
      return suppressOverlaps(boxes);
    },
  };
}

function suppressOverlaps(boxes: DetectorBox[]): DetectorBox[] {
  const ordered = [...boxes].sort((left, right) => right.confidence - left.confidence);
  const kept: DetectorBox[] = [];
  for (const box of ordered) {
    if (kept.some((other) => overlap(other, box) >= 0.5)) continue;
    kept.push(box);
  }
  return kept;
}

function overlap(left: DetectorBox, right: DetectorBox): number {
  const x1 = Math.max(left.x, right.x);
  const y1 = Math.max(left.y, right.y);
  const x2 = Math.min(left.x + left.width, right.x + right.width);
  const y2 = Math.min(left.y + left.height, right.y + right.height);
  const width = x2 - x1;
  const height = y2 - y1;
  if (width <= 0 || height <= 0) return 0;
  const intersection = width * height;
  const union = left.width * left.height + right.width * right.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}

async function collectDetections(detector: PersonDetector, frames: FrameIndexDoc[]): Promise<Detection[]> {
  const detections: Detection[] = [];
  for (const frame of frames) {
    const boxes = await detector.detect(frame);
    for (const box of boxes) {
      detections.push({ ...box, sequence: frame.sequence, ptsSeconds: frame.ptsSeconds, sourceTimestamp: frame.sourceTimestamp });
    }
  }
  return detections;
}

async function mergedTracks(db: Db, job: ProcessingJobDoc): Promise<TrackPath[]> {
  const siblings = await db
    .collection<ProcessingJobDoc>(VideoCollections.jobs)
    .find({
      organizationId: job.organizationId,
      videoFileId: job.videoFileId,
      pipelineVersion: job.pipelineVersion,
      segmentIndex: { $gte: 0 },
      kind: "video",
      status: "completed",
    })
    .toArray();
  const groups = [];
  for (const sibling of siblings) {
    const stored = await db.collection<TrackDoc>(VideoCollections.tracks).find({ processingJobId: sibling._id }).toArray();
    groups.push({
      segmentIndex: sibling.segmentIndex,
      tracks: stored.map((track) => ({ trackKey: track.trackKey, linkKey: track.linkKey, points: track.points })),
    });
  }
  return mergeSegmentTracks(groups, job.snapshot?.overlapSeconds ?? 5);
}

function identityStatusFor(job: ProcessingJobDoc, status: IdentityStatus): IdentityStatus {
  if (job.snapshot?.identityEnabled && job.snapshot.recognition.provider !== "none") return "pending_review";
  return status;
}

function trackDocument(job: ProcessingJobDoc, track: TrackPath, now: Date): TrackDoc {
  const startedAt = track.points[0]?.sourceTimestamp ?? now;
  const endedAt = track.points[track.points.length - 1]?.sourceTimestamp ?? startedAt;
  return {
    ...track,
    _id: new ObjectId(),
    organizationId: job.organizationId,
    locationId: job.locationId,
    cameraId: job.cameraId,
    videoFileId: job.videoFileId,
    processingJobId: job._id,
    pipelineVersion: job.pipelineVersion,
    startedAt,
    endedAt,
  };
}

async function locationEvents(db: Db, job: ProcessingJobDoc, events: PersonEventDoc[]): Promise<VisitEvent[]> {
  const active = await db
    .collection<ProcessingJobDoc>(VideoCollections.jobs)
    .find({
      organizationId: job.organizationId,
      locationId: job.locationId,
      pipelineVersion: job.pipelineVersion,
      active: true,
      _id: { $ne: job._id },
    })
    .toArray();
  const prior = active.length
    ? await db
        .collection<PersonEventDoc>(VideoCollections.events)
        .find({ organizationId: job.organizationId, processingJobId: { $in: active.map((item) => item._id) } })
        .toArray()
    : [];
  const kept = await db
    .collection<VisitDoc>(VideoCollections.visits)
    .find({
      organizationId: job.organizationId,
      locationId: job.locationId,
      pipelineVersion: job.pipelineVersion,
      status: "manually_corrected",
    })
    .toArray();
  const used = new Set(
    kept.flatMap((visit) => [visit.entryEventId?.toHexString(), visit.exitEventId?.toHexString()].filter((id): id is string => Boolean(id))),
  );
  const incoming = new Set(events.map((event) => event._id.toHexString()));
  return [...prior.filter((event) => !incoming.has(event._id.toHexString())), ...events]
    .filter((event) => !used.has(event._id.toHexString()))
    .map((event) => ({
      id: event._id.toHexString(),
      locationId: event.locationId.toHexString(),
      personId: event.personId?.toHexString() ?? null,
      linkKey: event.linkKey ?? `track:${event.trackKey}`,
      eventType: event.eventType,
      sourceTimestamp: event.sourceTimestamp,
      confidence: event.confidence,
    }));
}

async function clearDerived(db: Db, processingJobId: ObjectId): Promise<void> {
  await Promise.all([
    db.collection(VideoCollections.frames).deleteMany({ processingJobId }),
    db.collection(VideoCollections.tracks).deleteMany({ processingJobId }),
    db.collection(VideoCollections.crossings).deleteMany({ processingJobId }),
    db.collection(VideoCollections.events).deleteMany({ processingJobId }),
    db.collection(VideoCollections.visits).deleteMany({ processingJobId }),
    db.collection(VideoCollections.findings).deleteMany({ processingJobId }),
  ]);
}
