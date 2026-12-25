import type { Db, ObjectId } from "mongodb";
import { HttpError } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { sourceTimestamp } from "@/lib/features/video-processing/frame-index/sample";
import { verdictOf, type Check } from "@/lib/features/video-processing/explain";
import { jobIsStalled, type ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { TrackDoc } from "@/lib/features/video-processing/tracks/associate";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { withoutSecrets } from "@/lib/log";

// Everything the worker saved about one recording. Only modules/admin/processing.ts shows it. Customers see preview.ts.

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

/** One run of a recording: the chosen version, or the newest door count. */
export async function describeRuns(db: Db, file: VideoFileDoc, chosen: string | null) {
  const base = scope(file);
  const stored = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).find(base).sort({ createdAt: -1, _id: -1 }).toArray();
  const now = new Date();
  const jobs = stored.map((job) => jobDetails(job, now));
  const defaultVersion = (jobs.find((job) => job.kind === "direction-count")
    ?? jobs.find((job) => job.kind === "video" && job.stage)
    ?? jobs[0])?.version ?? null;
  const version = chosen || defaultVersion;
  const run = stored.filter((job) => job.pipelineVersion === version);
  const consolidation = run.find((job) => (job.kind === "consolidate" || job.kind === "direction-count") && job.status === "completed");
  const watched = run.filter((job) => job.kind === "direction-count" || job.kind === "video" || !job.kind);
  const collection = db.collection<StoredCrossing>(VideoCollections.crossings);
  const filter = consolidation ? { ...base, processingJobId: consolidation._id } : null;
  const [crossings, totals, samples, decisions] = await Promise.all([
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
    savedSamples(db, base, watched),
    trackDecisions(db, base, watched),
  ]);
  const saved = totals ?? { unique: 0, entered: 0, exited: 0 };
  const result = consolidation?.result;
  const entered = result?.enteredCount ?? saved.entered;
  const exited = result?.leftCount ?? saved.exited;
  const complete = saved.entered === entered && saved.exited === exited
    && (result?.crossingCount == null || saved.entered + saved.exited === result.crossingCount);
  const finished = watched.length > 0 && watched.every((job) => job.status === "completed" && job.diagnosticsStage && job.result?.frameCount);
  const frameCount = watched.reduce((sum, job) => sum + (job.result?.frameCount ?? 0), 0);
  const passageCounts = consolidation && (result || totals) ? { unique: complete ? saved.unique : null, entered, exited } : null;

  const checks: Check[] = [];
  if (passageCounts) checks.push({
    id: "totals", label: "Totals match the saved passages", state: complete ? "ok" : "problem",
    text: complete ? `${entered} entered and ${exited} exited, each with a saved passage.`
      : `The run counted ${entered} entered and ${exited} exited, but ${saved.entered} and ${saved.exited} passages are saved.`,
  });
  if (finished) {
    const door = watched.find((job) => job.kind === "direction-count");
    if (door && file.durationSeconds) {
      // The worker never takes more samples than the video has frames.
      const expected = Math.round(file.durationSeconds * Math.min(door.samplingFps, file.frameRate || door.samplingFps));
      const close = Math.abs(frameCount - expected) <= Math.max(2, expected * 0.05);
      checks.push({
        id: "sampled", label: "The whole video was sampled", state: close ? "ok" : "problem",
        text: `${frameCount.toLocaleString("en")} samples of about ${expected.toLocaleString("en")} expected.${close ? "" : " The video may be cut short, or its length is wrong."}`,
      });
    }
    const same = samples.frames === frameCount;
    checks.push({
      id: "saved", label: "Every sample was saved", state: same ? "ok" : "problem",
      text: `${samples.frames.toLocaleString("en")} of ${frameCount.toLocaleString("en")} samples are saved.`,
    });
    checks.push({
      id: "people", label: "People were found", state: samples.withPeople ? "ok" : "note",
      text: samples.withPeople ? `In ${samples.withPeople.toLocaleString("en")} of ${samples.frames.toLocaleString("en")} samples, at most ${samples.peak} at once.`
        : "Nobody was found in any sample. The clip may be empty, too dark, or show people too small to detect.",
    });
  }

  const displayed = crossings.slice(0, 200);
  const trackKeys = [...new Set(displayed.map((row) => row.trackKey))];
  const trackTimes = consolidation && trackKeys.length ? await passageTrackTimes(db, file, consolidation, trackKeys) : null;
  const recording = recordingDetails(file);
  return {
    recording,
    defaultVersion,
    version,
    jobs,
    verdict: verdictOf(recording, jobs.filter((job) => job.version === version), passageCounts, checks),
    checks,
    decisions,
    peakVisible: finished && samples.frames === frameCount ? samples.peak : null,
    passageCounts,
    crossings: displayed.map((row): DiagnosticPassage => ({
      id: row._id.toHexString(),
      time: (row.sourceTimestamp.getTime() - file.sourceStart.getTime()) / 1000,
      timestamp: row.sourceTimestamp.toISOString(),
      direction: row.direction,
      track: row.trackKey,
      trackTiming: trackTimes?.get(row.trackKey) ?? null,
    })),
    moreCrossings: crossings.length > 200,
  };
}

/** What the detector and tracker saw around `start`, in seconds. */
export async function samplesNear(db: Db, file: VideoFileDoc, jobId: ObjectId, start: number): Promise<DiagnosticFrame[]> {
  const base = scope(file);
  const job = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).findOne({ ...base, _id: jobId });
  if (!job) throw new HttpError(404, "Processing job not found", "JOB_NOT_FOUND");
  if (!job.diagnosticsStage) return [];
  return db.collection<DiagnosticFrame>(VideoCollections.diagnostics).find({
    ...base, processingJobId: jobId, attempt: job.attempt, time: { $gte: Math.max(0, start - 2.5), $lt: start + 9 },
  }, { projection: { _id: 0, sequence: 1, time: 1, boxes: 1, tracks: 1 } }).sort({ time: 1 }).toArray();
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

type Scope = ReturnType<typeof scope>;
/** The rows of each job's last try. */
const ofJobs = (base: Scope, jobs: ProcessingJobDoc[]) => ({ ...base, $or: jobs.map((job) => ({ processingJobId: job._id, attempt: job.attempt })) });

async function savedSamples(db: Db, base: Scope, jobs: ProcessingJobDoc[]): Promise<{ frames: number; withPeople: number; peak: number }> {
  const counts = jobs.length ? await db.collection(VideoCollections.diagnostics).aggregate<{ frames: number; withPeople: number; peak: number }>([
    { $match: ofJobs(base, jobs) },
    { $group: { _id: null, frames: { $sum: 1 }, withPeople: { $sum: { $cond: [{ $gt: [{ $size: "$boxes" }, 0] }, 1, 0] } }, peak: { $max: { $size: "$boxes" } } } },
  ]).next() : null;
  return counts ?? { frames: 0, withPeople: 0, peak: 0 };
}

/** How many tracks got each decision, also the ones that were not counted. */
async function trackDecisions(db: Db, base: Scope, jobs: ProcessingJobDoc[]): Promise<{ decision: string; tracks: number }[]> {
  const door = jobs.filter((job) => job.kind === "direction-count");
  return door.length ? db.collection(VideoCollections.diagnostics).aggregate<{ decision: string; tracks: number }>([
    { $match: ofJobs(base, door) },
    { $unwind: "$tracks" },
    { $match: { "tracks.decision": { $type: "string" } } },
    { $group: { _id: "$tracks.track", decision: { $last: "$tracks.decision" } } },
    { $group: { _id: "$decision", tracks: { $sum: 1 } } },
    { $sort: { tracks: -1, _id: 1 } },
    { $project: { _id: 0, decision: "$_id", tracks: 1 } },
  ]).toArray() : [];
}

function scope(file: VideoFileDoc): { organizationId: ObjectId; videoFileId: ObjectId } {
  return { organizationId: file.organizationId, videoFileId: file._id };
}

function recordingDetails(file: VideoFileDoc) {
  return {
    id: file._id.toHexString(),
    status: file.status ?? "ready",
    sourceStart: file.sourceStart.toISOString(),
    sourceEnd: file.sourceEnd?.toISOString() ?? null,
    startFrom: file.startFrom ?? null,
    uploadedAt: file.createdAt?.toISOString() ?? null,
    duration: file.durationSeconds ?? null,
    width: file.width ?? null,
    height: file.height ?? null,
    frameRate: file.frameRate ?? null,
    rotation: file.rotation ?? null,
    codec: file.codec ?? null,
    byteSize: file.byteSize ?? null,
    normalized: Boolean(file.normalizedKey),
    unsupportedReason: file.unsupportedReason ? String(withoutSecrets(file.unsupportedReason)) : null,
  };
}

const DOOR_STAGES = ["prepare", "detect", "track", "direction"] as const;

function stageDetails(job: ProcessingJobDoc) {
  const kind = job.kind ?? "video";
  const order = kind === "direction-count" ? DOOR_STAGES : kind === "video" ? (["detect", "track"] as const) : [];
  const started = job.status !== "queued" && job.status !== "blocked";
  const current = Math.max(0, (order as readonly string[]).indexOf(job.diagnosticsStage ?? ""));
  return order.map((id, index) => {
    const state = job.status === "completed" || (started && index < current) ? "completed" : started && index === current ? job.status : "waiting";
    const from = job.stageTimes?.[id];
    const next = order[index + 1];
    const until = (next && job.stageTimes?.[next]) ?? (started && job.status !== "running" ? job.completedAt : null);
    return { id, state, seconds: started && from && until ? (until.getTime() - from.getTime()) / 1000 : null };
  });
}

function jobDetails(job: ProcessingJobDoc, now: Date) {
  return {
    id: job._id.toHexString(),
    version: job.pipelineVersion,
    kind: job.kind ?? "video",
    status: job.status,
    stalled: jobIsStalled(job, now),
    stage: job.diagnosticsStage ?? null,
    stages: stageDetails(job),
    samplingFps: job.samplingFps,
    segment: job.segmentIndex,
    start: job.segmentStartSeconds,
    end: job.segmentEndSeconds,
    model: job.detectorName ?? job.snapshot?.detection.providers.map((provider) => provider.name).join(", ") ?? null,
    modelVersion: job.detectorVersion ?? null,
    tracker: job.snapshot?.tracking.provider ?? (job.kind === "direction-count" ? "iou" : null),
    boundary: job.boundary ?? null,
    result: job.result ?? null,
    error: job.error ? String(withoutSecrets(job.error)) : null,
    attempt: job.attempt,
    worker: job.worker ?? null,
    requestId: job.requestId ?? null,
    createdAt: job.createdAt?.toISOString() ?? null,
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    seconds: job.startedAt && job.completedAt ? (job.completedAt.getTime() - job.startedAt.getTime()) / 1000 : null,
  };
}

export type DiagnosticRecording = ReturnType<typeof recordingDetails>;
export type DiagnosticJob = ReturnType<typeof jobDetails>;
