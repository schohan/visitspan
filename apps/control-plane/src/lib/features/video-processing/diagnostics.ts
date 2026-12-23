import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import type { Db, ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { sourceTimestamp } from "@/lib/features/video-processing/frame-index/sample";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { TrackDoc } from "@/lib/features/video-processing/tracks/associate";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { resolveLocalPath } from "@/lib/load-env";
import { permissionSet, requireAuth, resolveTenantContext, withRequest, type RequestContext } from "@/lib/middleware/tenant";
import type { OrganizationDoc } from "@/lib/types";
import { pageArgs, requireObjectId } from "@/lib/validate";

export type DiagnosticBox = { x: number; y: number; width: number; height: number; confidence: number };
export type DiagnosticFrame = {
  sequence: number;
  time: number;
  boxes: DiagnosticBox[];
  tracks?: Array<{ box: number; track: string; decision: string | null }>;
};
type TrackTiming = { firstSeen: string; lastSeen: string };
export type DiagnosticPassage = {
  id: string;
  time: number;
  timestamp: string;
  direction: "entry" | "exit";
  track: string;
  trackTiming: TrackTiming | null;
};
type StoredCrossing = { sourceTimestamp: Date; direction: "entry" | "exit"; trackKey: string };

export function diagnosticRecordings(request: Request, orgId: string): Promise<Response> {
  return workspaceResponse(request, orgId, null, async ({ db }, org, permissions) => {
    const organization = { id: org._id.toHexString(), name: org.name };
    // The workspace reads the organization's name here for roles without org.view.
    if (!permissions.has("camera.view")) return json({ organization, items: [], nextCursor: null });
    const organizationId = requireObjectId(orgId, "INVALID_ORG_ID");
    const { cursor, limit } = pageArgs(new URL(request.url));
    const files = await db.collection<VideoFileDoc>(VideoCollections.files).find({
      organizationId, status: { $ne: "deleted" }, ...(cursor ? { _id: { $lt: cursor } } : {}),
    }).sort({ _id: -1 }).limit(limit).toArray();
    return json({
      organization,
      items: files.map(recordingDetails),
      nextCursor: files.length === limit ? files.at(-1)?._id.toHexString() ?? null : null,
    });
  });
}

export function diagnosticRun(request: Request, orgId: string, videoId: string): Promise<Response> {
  return workspaceResponse(request, orgId, "camera.view", async (ctx) => {
    const file = await findRecording(ctx, orgId, videoId);
    const base = scope(file);
    const stored = await ctx.db.collection<ProcessingJobDoc>(VideoCollections.jobs).find(base)
      .sort({ createdAt: -1, _id: -1 }).toArray();
    const jobs = stored.map(jobDetails);
    const defaultVersion = (jobs.find((job) => job.kind === "direction-count")
      ?? jobs.find((job) => job.kind === "video" && job.stage)
      ?? jobs[0])?.version ?? null;
    const version = new URL(request.url).searchParams.get("version") || defaultVersion;
    const consolidation = stored.find((job) =>
      (job.kind === "consolidate" || job.kind === "direction-count")
      && job.pipelineVersion === version && job.status === "completed",
    );
    const collection = ctx.db.collection<StoredCrossing>(VideoCollections.crossings);
    const filter = consolidation ? { ...base, processingJobId: consolidation._id } : null;
    const [crossings, totals, peakVisible] = await Promise.all([
      filter ? collection.find(filter).sort({ sourceTimestamp: 1, _id: 1 }).limit(201).toArray() : [],
      filter ? collection.aggregate<{ unique: number; entered: number; exited: number }>([
        { $match: filter },
        { $group: {
          _id: "$trackKey",
          entered: { $sum: { $cond: [{ $eq: ["$direction", "entry"] }, 1, 0] } },
          exited: { $sum: { $cond: [{ $eq: ["$direction", "exit"] }, 1, 0] } },
        } },
        { $group: { _id: null, unique: { $sum: 1 }, entered: { $sum: "$entered" }, exited: { $sum: "$exited" } } },
      ]).next() : null,
      peakPeopleSeen(ctx.db, base, stored.filter((job) => job.pipelineVersion === version
        && (job.kind === "direction-count" || job.kind === "video" || !job.kind))),
    ]);
    const saved = totals ?? { unique: 0, entered: 0, exited: 0 };
    const result = consolidation?.result;
    const entered = result?.enteredCount ?? saved.entered;
    const exited = result?.leftCount ?? saved.exited;
    const complete = saved.entered === entered && saved.exited === exited
      && (result?.crossingCount == null || saved.entered + saved.exited === result.crossingCount);
    const displayedCrossings = crossings.slice(0, 200);
    const trackKeys = [...new Set(displayedCrossings.map((row) => row.trackKey))];
    const trackTimes = consolidation && trackKeys.length ? await passageTrackTimes(ctx.db, file, consolidation, trackKeys) : null;
    return json({
      recording: recordingDetails(file),
      defaultVersion,
      version,
      jobs,
      peakVisible,
      passageCounts: consolidation && (result || totals) ? { unique: complete ? saved.unique : null, entered, exited } : null,
      crossings: displayedCrossings.map((row): DiagnosticPassage => ({
        id: row._id.toHexString(),
        time: (row.sourceTimestamp.getTime() - file.sourceStart.getTime()) / 1000,
        timestamp: row.sourceTimestamp.toISOString(),
        direction: row.direction,
        track: row.trackKey,
        trackTiming: trackTimes?.get(row.trackKey) ?? null,
      })),
      moreCrossings: crossings.length > 200,
    });
  });
}

async function passageTrackTimes(db: Db, file: VideoFileDoc, job: ProcessingJobDoc, trackKeys: string[]): Promise<Map<string, TrackTiming>> {
  const filter = { ...scope(file), processingJobId: job._id };
  if (job.kind === "direction-count") {
    const tracks = await db.collection(VideoCollections.diagnostics).aggregate<{ _id: string; start: number; end: number }>([
      { $match: { ...filter, attempt: job.attempt, "tracks.track": { $in: trackKeys } } },
      { $unwind: "$tracks" },
      { $match: { "tracks.track": { $in: trackKeys } } },
      { $group: { _id: "$tracks.track", start: { $min: "$time" }, end: { $max: "$time" } } },
    ]).toArray();
    return new Map(tracks.map((track) => [track._id, {
      firstSeen: sourceTimestamp(file.sourceStart, track.start).toISOString(),
      lastSeen: sourceTimestamp(file.sourceStart, track.end).toISOString(),
    }]));
  }

  const tracks = await db.collection<TrackDoc>(VideoCollections.tracks)
    .find({ ...filter, trackKey: { $in: trackKeys } })
    .project<Pick<TrackDoc, "trackKey" | "startedAt" | "endedAt">>({ trackKey: 1, startedAt: 1, endedAt: 1 })
    .toArray();
  return new Map(tracks.map((track) => [track.trackKey, {
    firstSeen: track.startedAt.toISOString(),
    lastSeen: track.endedAt.toISOString(),
  }]));
}

async function peakPeopleSeen(db: Db, base: ReturnType<typeof scope>, jobs: ProcessingJobDoc[]): Promise<number | null> {
  if (!jobs.length || jobs.some((job) => job.status !== "completed" || !job.diagnosticsStage || !job.result?.frameCount)) return null;
  const expectedFrames = jobs.reduce((sum, job) => sum + (job.result?.frameCount ?? 0), 0);
  const counts = await db.collection(VideoCollections.diagnostics).aggregate<{ frames: number; peak: number }>([
    { $match: { ...base, $or: jobs.map((job) => ({ processingJobId: job._id, attempt: job.attempt })) } },
    { $group: { _id: null, frames: { $sum: 1 }, peak: { $max: { $size: "$boxes" } } } },
  ]).next();
  return counts?.frames === expectedFrames ? counts.peak : null;
}

export function diagnosticSamples(request: Request, orgId: string, videoId: string): Promise<Response> {
  return workspaceResponse(request, orgId, "camera.view", async (ctx) => {
    const file = await findRecording(ctx, orgId, videoId);
    const params = new URL(request.url).searchParams;
    const id = requireObjectId(params.get("job") ?? "", "INVALID_JOB_ID");
    const start = Number(params.get("start") ?? 0);
    if (!Number.isFinite(start) || start < 0) throw new HttpError(400, "Invalid clip time", "INVALID_TIME");
    const base = scope(file);
    const job = await ctx.db.collection<ProcessingJobDoc>(VideoCollections.jobs).findOne({ ...base, _id: id });
    if (!job) throw new HttpError(404, "Processing job not found", "JOB_NOT_FOUND");
    const frames = job.diagnosticsStage ? await ctx.db.collection<DiagnosticFrame>(VideoCollections.diagnostics).find({
      ...base,
      processingJobId: id,
      attempt: job.attempt,
      time: { $gte: Math.max(0, start - 2.5), $lt: start + 9 },
    }, { projection: { _id: 0, sequence: 1, time: 1, boxes: 1, tracks: 1 } }).sort({ time: 1 }).toArray() : [];
    return json({ frames });
  });
}

export function diagnosticMedia(request: Request, orgId: string, videoId: string): Promise<Response> {
  return workspaceResponse(request, orgId, "camera.view", async (ctx) => {
    const file = await findRecording(ctx, orgId, videoId);
    const key = file.normalizedKey || file.storageKey;
    if (!key || file.status === "unsupported" || file.status === "incoming") {
      throw new HttpError(404, "Recording media is unavailable", "MEDIA_NOT_FOUND");
    }
    const handle = await open(resolveLocalPath(key), "r").catch(() => null);
    if (!handle) throw new HttpError(404, "Recording media is unavailable", "MEDIA_NOT_FOUND");
    let streaming = false;
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size) throw new HttpError(404, "Recording media is unavailable", "MEDIA_NOT_FOUND");
      const headers = new Headers({
        "accept-ranges": "bytes",
        "content-type": key.toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4",
        "x-content-type-options": "nosniff",
      });
      const range = request.headers.get("range");
      const bounds = range === null ? { start: 0, end: info.size - 1 } : byteRange(range, info.size);
      if (!bounds) {
        headers.set("content-range", `bytes */${info.size}`);
        return new Response(null, { headers, status: 416 });
      }
      const { start, end } = bounds;
      headers.set("content-length", String(end - start + 1));
      if (range !== null) headers.set("content-range", `bytes ${start}-${end}/${info.size}`);
      const status = range === null ? 200 : 206;
      if (request.method === "HEAD") return new Response(null, { headers, status });
      const stream = Readable.toWeb(handle.createReadStream({ start, end })) as ReadableStream<Uint8Array>;
      streaming = true;
      return new Response(stream, { headers, status });
    } finally {
      if (!streaming) await handle.close();
    }
  });
}

function byteRange(range: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start < size && start <= end ? { start, end } : null;
}

async function workspaceResponse(
  request: Request,
  orgId: string,
  permission: string | null,
  run: (ctx: RequestContext, organization: OrganizationDoc, permissions: Set<string>) => Promise<Response>,
): Promise<Response> {
  const response = await withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    if (actor.type !== "user") throw new HttpError(403, "Workspace session required", "INSUFFICIENT_PERMISSION");
    const { org } = await resolveTenantContext(ctx.db, orgId, actor);
    const permissions = await permissionSet(ctx.db, actor, org._id);
    if (permission && !permissions.has(permission)) throw new HttpError(403, "Missing permission", "INSUFFICIENT_PERMISSION");
    return run(ctx, org, permissions);
  });
  response.headers.set("cache-control", "private, no-store");
  return response;
}

async function findRecording(ctx: RequestContext, orgId: string, videoId: string): Promise<VideoFileDoc> {
  const file = await ctx.db.collection<VideoFileDoc>(VideoCollections.files).findOne({
    _id: requireObjectId(videoId, "INVALID_VIDEO_ID"),
    organizationId: requireObjectId(orgId, "INVALID_ORG_ID"),
    status: { $ne: "deleted" },
  });
  if (!file) throw new HttpError(404, "Recording not found", "VIDEO_NOT_FOUND");
  return file;
}

function scope(file: VideoFileDoc): { organizationId: ObjectId; videoFileId: ObjectId } {
  return { organizationId: file.organizationId, videoFileId: file._id };
}

function recordingDetails(file: VideoFileDoc) {
  return {
    id: file._id.toHexString(),
    name: file.originalName ?? "Recording",
    status: file.status ?? "ready",
    sourceStart: file.sourceStart.toISOString(),
    sourceEnd: file.sourceEnd?.toISOString() ?? null,
    duration: file.durationSeconds,
    width: file.width,
    height: file.height,
    codec: file.codec,
    normalized: Boolean(file.normalizedKey),
    unsupportedReason: file.unsupportedReason ?? null,
  };
}

function jobDetails(job: ProcessingJobDoc) {
  return {
    id: job._id.toHexString(),
    version: job.pipelineVersion,
    kind: job.kind ?? "video",
    status: job.status,
    stage: job.diagnosticsStage ?? null,
    samplingFps: job.samplingFps,
    segment: job.segmentIndex,
    start: job.segmentStartSeconds,
    end: job.segmentEndSeconds,
    model: job.detectorName ?? job.snapshot?.detection.providers.map((provider) => provider.name).join(", ") ?? null,
    modelVersion: job.detectorVersion,
    tracker: job.snapshot?.tracking.provider ?? (job.kind === "direction-count" ? "iou" : null),
    boundary: job.boundary ?? null,
    result: job.result,
    error: job.error,
    attempt: job.attempt,
  };
}

export type DiagnosticRecording = ReturnType<typeof recordingDetails>;
export type DiagnosticJob = ReturnType<typeof jobDetails>;
