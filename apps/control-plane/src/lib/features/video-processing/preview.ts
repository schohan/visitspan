import type { Db, ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { reportingWindow, type Range } from "@/lib/features/reporting-assistant/time";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { DiagnosticFrame } from "@/lib/features/video-processing/diagnostics";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import { streamRecording } from "@/lib/features/video-processing/video-file/stream";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { accessIn, requireAuth, requirePermission, resolveTenantContext, runTenant, withRequest, type RequestContext } from "@/lib/middleware/tenant";
import { openGaps } from "@/lib/modules/premises/coverage";
import { PremisesCollections, type CameraDoc, type LocationDoc } from "@/lib/modules/premises/documents";
import { optionalQueryId } from "@/lib/modules/premises/shared";
import { DOOR_ROLES } from "@/lib/modules/premises/traffic";
import type { LocationType } from "@/lib/modules/premises/wording";
import { requireObjectId } from "@/lib/validate";

// Footage as a manager sees it: recordings, entries, exits and outlines of people. Track numbers, confidence,
// models and processing stages stay in diagnostics.ts.

const LIMIT = { maxTimeMS: 5000 };
const MAX_RECORDINGS = 1000;
const MAX_PASSAGES = 2000;
/** An outline says Entry or Exit this close to the passage, in seconds. */
const NEAR = 1.5;
/** Recorders leave short breaks between files. */
const SHORT_GAP = 60_000;

type Direction = "entry" | "exit";
type Listed = Pick<VideoFileDoc, "_id" | "cameraId" | "originalName" | "sourceStart" | "sourceEnd" | "durationSeconds" | "width" | "height" | "normalizedKey"> & { status?: string | null };
type JobState = Pick<ProcessingJobDoc, "videoFileId" | "kind" | "status" | "result">;
export type PreviewRecording = {
  id: string; name: string | null; cameraId: string; camera: string; start: string; end: string; duration: number;
  width: number | null; height: number | null;
  /** Changes when a playable copy of the file is ready, so the browser loads it again. */
  copy: 0 | 1;
  count: "done" | "counting" | "failed" | "none"; entries: number | null; exits: number | null;
};
export type Problem = { cameraId: string; camera: string } & (
  | { kind: "failed" | "unsupported"; count: number }
  | { kind: "gaps"; seconds: number }
  | { kind: "no_recordings" }
);
export type PreviewList = {
  timezone: string; type: LocationType; from: string; until: string; recordings: PreviewRecording[]; truncated: boolean;
  /** When the newest recording of this location began, in any period. */
  latest: string | null;
  problems: Problem[];
};
export type PreviewFrame = { time: number; people: { x: number; y: number; width: number; height: number; passage: Direction | null }[] };
export type PreviewDetail = { passages: { time: number; direction: Direction }[]; frames: PreviewFrame[] };

function privately(response: Response): Response {
  response.headers.set("cache-control", "private, no-store");
  return response;
}

/** The recordings of a period at one location, or of the day of one recording. Oldest first, and what stands in the way of a full count. */
export function previewList(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) => runTenant(ctx, orgId, "camera.view", async ({ db, orgId: organizationId }) => {
    const url = new URL(request.url);
    const videoId = url.searchParams.get("videoId");
    const recording = videoId ? await findRecording(ctx, orgId, videoId) : null;
    const locationId = recording?.locationId ?? optionalQueryId(url, "locationId");
    if (!locationId) throw new HttpError(400, "locationId is required", "VALIDATION_ERROR");
    const location = await db.collection<LocationDoc>(PremisesCollections.locations).findOne({ _id: locationId, organizationId });
    if (!location) throw new HttpError(404, "Location not found", "LOCATION_NOT_FOUND");
    const now = new Date();
    const day = recording?.sourceStart.toLocaleDateString("en-CA", { timeZone: location.timezone });
    const window = reportingWindow(day ?? url.searchParams.get("period") ?? "today", location.timezone, now);
    if (!window) throw new HttpError(400, "Use a day or a range of up to one year", "INVALID_PERIOD");
    const cameraId = optionalQueryId(url, "cameraId");
    const { from, until } = window;
    const scope = { organizationId, locationId, ...(cameraId ? { cameraId } : {}) };
    const files = db.collection<Listed>(VideoCollections.files);

    const [cameras, stored, spans, unsupported, newest] = await Promise.all([
      db.collection<CameraDoc>(PremisesCollections.cameras).find({ organizationId, locationId }, LIMIT).sort({ _id: 1 }).toArray(),
      files.find({ ...scope, status: { $in: ["ready", null] }, sourceStart: { $lt: until }, sourceEnd: { $gt: from } }, {
        projection: { cameraId: 1, originalName: 1, sourceStart: 1, sourceEnd: 1, durationSeconds: 1, width: 1, height: 1, normalizedKey: 1 }, ...LIMIT,
      }).sort({ sourceStart: -1, _id: -1 }).limit(MAX_RECORDINGS + 1).toArray(),
      // Expired footage was recorded too, so it is not a gap.
      files.find({ ...scope, status: { $in: ["ready", "deleted", null] }, sourceStart: { $lt: until }, sourceEnd: { $gt: from } }, {
        projection: { cameraId: 1, sourceStart: 1, sourceEnd: 1 }, ...LIMIT,
      }).toArray(),
      files.aggregate<{ _id: ObjectId; count: number }>([
        { $match: { ...scope, status: "unsupported", sourceStart: { $gte: from, $lt: until } } }, { $group: { _id: "$cameraId", count: { $sum: 1 } } },
      ], LIMIT).toArray(),
      files.find({ ...scope, status: { $in: ["ready", null] } }, { projection: { sourceStart: 1 }, ...LIMIT }).sort({ sourceStart: -1 }).limit(1).next(),
    ]);
    const shown = stored.slice(0, MAX_RECORDINGS).reverse();
    const states = await countStates(db, organizationId, shown.map((file) => file._id));
    const names = new Map(cameras.map((camera) => [camera._id.toHexString(), camera.name]));
    const recordings = shown.map((file): PreviewRecording => ({
      id: file._id.toHexString(),
      name: file.originalName ?? null,
      cameraId: file.cameraId.toHexString(),
      camera: names.get(file.cameraId.toHexString()) ?? "Camera",
      start: file.sourceStart.toISOString(),
      end: file.sourceEnd!.toISOString(),
      duration: file.durationSeconds ?? (file.sourceEnd!.getTime() - file.sourceStart.getTime()) / 1000,
      width: file.width ?? null,
      height: file.height ?? null,
      copy: file.normalizedKey ? 1 : 0,
      ...(states.get(file._id.toHexString()) ?? { count: "none", entries: null, exits: null }),
    }));

    const live = now.getTime() - until.getTime() < SHORT_GAP;
    const problems = cameras.filter((camera) => camera.status === "active" && (!cameraId || camera._id.equals(cameraId))).flatMap((camera): Problem[] => {
      const about = { cameraId: camera._id.toHexString(), camera: camera.name };
      const failed = recordings.filter((item) => item.cameraId === about.cameraId && item.count === "failed").length;
      const rejected = unsupported.find((row) => row._id.equals(camera._id))?.count ?? 0;
      const ranges = spans.filter((file) => file.cameraId.equals(camera._id)).map((file): Range => ({ start: file.sourceStart, end: file.sourceEnd! }));
      const found: Problem[] = [
        ...(failed ? [{ ...about, kind: "failed" as const, count: failed }] : []),
        ...(rejected ? [{ ...about, kind: "unsupported" as const, count: rejected }] : []),
      ];
      if (!DOOR_ROLES.includes(camera.role)) return found;
      if (!ranges.length) return rejected ? found : [...found, { ...about, kind: "no_recordings" }];
      // Today's footage arrives through the day, so what comes after the last recording is not missing yet.
      const end = live ? new Date(Math.min(until.getTime(), Math.max(...ranges.map((range) => range.end.getTime())))) : until;
      const missing = openGaps(from, end, ranges, location.timezone, location.configuration?.operatingHours)
        .map((gap) => gap.end.getTime() - gap.start.getTime()).filter((length) => length >= SHORT_GAP);
      return missing.length ? [...found, { ...about, kind: "gaps", seconds: Math.round(missing.reduce((sum, length) => sum + length, 0) / 1000) }] : found;
    });

    return privately(json({
      timezone: location.timezone, type: location.type ?? "other", from: from.toISOString(), until: until.toISOString(), recordings,
      truncated: stored.length > MAX_RECORDINGS, latest: newest?.sourceStart.toISOString() ?? null, problems,
    } satisfies PreviewList));
  }));
}

/** The newest door count decides. Recordings from the older pipeline have none, so all their steps do. */
async function countStates(db: Db, organizationId: ObjectId, ids: ObjectId[]) {
  const jobs = ids.length ? await db.collection<JobState>(VideoCollections.jobs)
    .find({ organizationId, videoFileId: { $in: ids } }, { projection: { videoFileId: 1, kind: 1, status: 1, result: 1 }, ...LIMIT })
    .sort({ createdAt: -1, _id: -1 }).toArray() : [];
  const byFile = new Map<string, JobState[]>();
  for (const job of jobs) byFile.set(job.videoFileId.toHexString(), [...(byFile.get(job.videoFileId.toHexString()) ?? []), job]);
  return new Map([...byFile].map(([id, own]) => {
    const door = own.find((job) => job.kind === "direction-count");
    const deciding = door ? [door] : own;
    const has = (...statuses: ProcessingJobDoc["status"][]) => deciding.some((job) => statuses.includes(job.status));
    const count: PreviewRecording["count"] = has("queued", "running", "blocked") && !has("failed") ? "counting"
      : has("failed") ? "failed" : has("completed") ? "done" : "none";
    const result = count === "done" ? door?.result : null;
    return [id, { count, entries: result?.enteredCount ?? null, exits: result?.leftCount ?? null }];
  }));
}

/** The entries and exits of one recording, and the people seen in the nine seconds from `start`. */
export function previewRecording(request: Request, orgId: string, videoId: string): Promise<Response> {
  return withRequest(request, (ctx) => runTenant(ctx, orgId, "camera.view", async (tenant) => {
    const start = Number(new URL(request.url).searchParams.get("start") ?? 0);
    if (!Number.isFinite(start) || start < 0) throw new HttpError(400, "Invalid clip time", "INVALID_TIME");
    const file = await findRecording(tenant, orgId, videoId);
    const base = { organizationId: tenant.orgId, videoFileId: file._id };
    const completed = await tenant.db.collection<ProcessingJobDoc>(VideoCollections.jobs)
      .find({ ...base, status: "completed" }, LIMIT).sort({ createdAt: -1, _id: -1 }).toArray();
    const counted = completed.find((job) => job.kind === "direction-count") ?? completed.find((job) => job.kind === "consolidate");
    if (!counted) return privately(json({ passages: [], frames: [] } satisfies PreviewDetail));
    const watched = counted.kind === "direction-count" ? [counted]
      : completed.filter((job) => (job.kind ?? "video") === "video" && job.pipelineVersion === counted.pipelineVersion);
    const [crossings, frames] = await Promise.all([
      tenant.db.collection<{ sourceTimestamp: Date; direction: Direction; trackKey: string }>(VideoCollections.crossings)
        .find({ ...base, processingJobId: counted._id }, LIMIT).sort({ sourceTimestamp: 1, _id: 1 }).limit(MAX_PASSAGES).toArray(),
      watched.length ? tenant.db.collection<DiagnosticFrame>(VideoCollections.diagnostics).find({
        ...base, $or: watched.map((job) => ({ processingJobId: job._id, attempt: job.attempt })), time: { $gte: Math.max(0, start - 1), $lt: start + 9 },
      }, { projection: { _id: 0, time: 1, boxes: 1, tracks: 1 }, ...LIMIT }).sort({ time: 1 }).toArray() : [],
    ]);
    const passages = crossings.map((row) => ({
      track: row.trackKey, time: (row.sourceTimestamp.getTime() - file.sourceStart.getTime()) / 1000, direction: row.direction,
    }));
    return privately(json({
      passages: passages.map(({ time, direction }) => ({ time, direction })),
      frames: frames.map((frame) => ({
        time: frame.time,
        people: frame.boxes.map(({ x, y, width, height }, index) => {
          const track = frame.tracks?.find((row) => row.box === index)?.track;
          const passage = passages.find((item) => item.track === track && Math.abs(item.time - frame.time) <= NEAR);
          return { x, y, width, height, passage: passage?.direction ?? null };
        }),
      })),
    } satisfies PreviewDetail));
  }));
}

/** A player asks for many small ranges, so this does not count towards the request limit. */
export function previewMedia(request: Request, orgId: string, videoId: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    if (actor.type !== "user") throw new HttpError(403, "Workspace session required", "INSUFFICIENT_PERMISSION");
    const { org } = await resolveTenantContext(ctx.db, orgId, actor);
    requirePermission(await accessIn(ctx.db, actor, org._id), "camera.view");
    return privately(await streamRecording(request, await findRecording(ctx, orgId, videoId)));
  });
}

async function findRecording(ctx: Pick<RequestContext, "db">, orgId: string, videoId: string): Promise<VideoFileDoc> {
  const file = await ctx.db.collection<VideoFileDoc>(VideoCollections.files).findOne({
    _id: requireObjectId(videoId, "INVALID_VIDEO_ID"),
    organizationId: requireObjectId(orgId, "INVALID_ORG_ID"),
    status: { $ne: "deleted" },
  });
  if (!file) throw new HttpError(404, "Recording not found", "VIDEO_NOT_FOUND");
  return file;
}
