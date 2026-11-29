import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { crossingDemoBox, scriptedDetector } from "@/lib/features/video-processing/detection/scripted";
import { parseShowinfo, sourceTimestamp, listFrameIndex } from "@/lib/features/video-processing/frame-index/sample";
import { createProcessingJob, findProcessingJob } from "@/lib/features/video-processing/processing-job/jobs";
import { detectCrossings } from "@/lib/features/video-processing/crossings/detect";
import { runProcessingJob } from "@/lib/features/video-processing/run";
import { associateTracks } from "@/lib/features/video-processing/tracks/associate";
import { registerVideoFile } from "@/lib/features/video-processing/video-file/register";
import { correlateVisits, listActiveVisits } from "@/lib/features/video-processing/visit/correlate";
import { mergeSegmentTracks, segmentWindows } from "@/lib/features/video-processing/segments";
import { resolveSamplingFps, type PipelineSnapshot } from "@/lib/features/video-processing/snapshot";
import { recordingGaps } from "@/lib/modules/premises/coverage";
import { sweepRetention } from "@/lib/features/video-processing/retention/sweep";
import { VideoCollections } from "@/lib/features/video-processing/collections";

const execFileAsync = promisify(execFile);

describe("video processing", () => {
  it("reports a coverage gap and deletes an expired recording", async () => {
    const db = await getMongoDb();
    const organizationId = new ObjectId();
    const locationId = new ObjectId();
    const cameraId = new ObjectId();
    const createdAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    await db.collection("organizations").insertOne({
      _id: organizationId,
      organizationId,
      name: "Retention",
      slug: `retention-${organizationId.toHexString()}`,
      ownerId: new ObjectId(),
      plan: "free",
      settings: { region: "", timezone: "UTC", retention: { videoDays: 1, faceImageDays: null, embeddingDays: null, eventDays: null } },
      status: "active",
      createdAt,
      updatedAt: createdAt,
    });
    await db.collection("cameras").insertOne({
      _id: cameraId,
      organizationId,
      locationId,
      name: "Door",
      status: "active",
      retentionDays: null,
    });
    const directory = await mkdtemp(path.join(tmpdir(), "visitspan-retain-"));
    const clip = path.join(directory, "old.mp4");
    await import("node:fs/promises").then((fs) => fs.writeFile(clip, "old"));
    await db.collection(VideoCollections.files).insertOne({
      _id: new ObjectId(),
      organizationId,
      locationId,
      cameraId,
      checksumSha256: "c".repeat(64),
      storageKey: clip,
      byteSize: 3,
      sourceStart: new Date("2026-01-01T00:00:00.000Z"),
      sourceEnd: new Date("2026-01-01T01:00:00.000Z"),
      durationSeconds: 3600,
      codec: "h264",
      width: 160,
      height: 120,
      frameRate: 5,
      immutable: true,
      status: "ready",
      createdAt,
    });
    await db.collection(VideoCollections.jobs).insertOne({
      _id: new ObjectId(),
      organizationId,
      locationId,
      cameraId,
      videoFileId: new ObjectId(),
      status: "failed",
      pipelineVersion: "1",
      segmentIndex: 0,
      createdAt,
    });
    const { buildCoverage } = await import("@/lib/modules/premises/coverage");
    const report = await buildCoverage(db, organizationId, {
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2026-01-01T02:00:00.000Z"),
    });
    expect(report.complete).toBe(false);
    expect(report.cameras[0]?.failed).toBe(1);
    expect(report.cameras[0]?.gaps.length).toBeGreaterThan(0);
    const swept = await sweepRetention(db, new Date());
    expect(swept.videos).toBe(1);
    const audit = await db.collection("auditLogs").findOne({ organizationId, action: "retention.video" });
    expect(audit?.actor.type).toBe("system");
    await rm(directory, { recursive: true, force: true });
  });

  it("reads presentation timestamps instead of frame numbers", () => {
    const line = "n:   4 pts:   9216 pts_time:0.9     duration:   1024 duration_time:0.1";
    const [frame] = parseShowinfo(line);
    expect(frame).toMatchObject({ sequence: 4, pts: 9216, ptsSeconds: 0.9 });
    const start = new Date("2026-01-01T00:00:00.000Z");
    expect(sourceTimestamp(start, frame?.ptsSeconds ?? 0).toISOString()).toBe("2026-01-01T00:00:00.900Z");
  });

  it("keeps anonymous people apart unless they share a link", () => {
    const entered = new Date("2026-01-01T00:00:00.000Z");
    const exited = new Date("2026-01-01T01:00:00.000Z");
    const separate = correlateVisits(
      [event("in-a", "entered", entered, "track-a"), event("out-b", "exited", exited, "track-b")],
      8 * 60 * 60,
    );
    expect(separate.find((visit) => visit.status === "closed")).toBeUndefined();
    expect(separate.find((visit) => visit.status === "open")?.durationSeconds).toBeNull();
    expect(separate.find((visit) => visit.status === "incomplete")?.durationSeconds).toBeNull();

    const paired = correlateVisits(
      [
        event("door-in", "entered", entered, "visitor-1"),
        event("door-out", "exited", exited, "visitor-1"),
      ],
      8 * 60 * 60,
    );
    expect(paired).toEqual([
      expect.objectContaining({
        status: "closed",
        durationSeconds: 3600,
        entryEventId: "door-in",
        exitEventId: "door-out",
      }),
    ]);
  });

  it("joins a person who crosses a segment boundary and leaves the next segment", () => {
    expect(segmentWindows(700, 300, 5).map((window) => [window.start, window.end])).toEqual([
      [0, 305],
      [300, 605],
      [600, 700],
    ]);
    expect(resolveSamplingFps({ cameraFps: null, locationFps: 2, organizationFps: 8 })).toBe(2);
    expect(resolveSamplingFps({})).toBe(5);
    const start = new Date("2026-01-01T00:00:00.000Z");
    const merged = mergeSegmentTracks(
      [
        {
          segmentIndex: 0,
          tracks: [
            {
              trackKey: "t1",
              linkKey: "visitor-1",
              points: [
                { sequence: 0, ptsSeconds: 0, sourceTimestamp: start, x: 0.2, y: 0.5 },
                { sequence: 1, ptsSeconds: 1, sourceTimestamp: new Date(start.getTime() + 1000), x: 0.45, y: 0.5 },
              ],
            },
          ],
        },
        {
          segmentIndex: 1,
          tracks: [
            {
              trackKey: "t9",
              linkKey: "visitor-1",
              points: [
                { sequence: 2, ptsSeconds: 1.2, sourceTimestamp: new Date(start.getTime() + 1200), x: 0.48, y: 0.5 },
                { sequence: 3, ptsSeconds: 2, sourceTimestamp: new Date(start.getTime() + 2000), x: 0.8, y: 0.5 },
              ],
            },
          ],
        },
      ],
      5,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.points).toHaveLength(4);
    const from = new Date("2026-01-02T00:00:00.000Z");
    const to = new Date("2026-01-02T02:00:00.000Z");
    const gaps = recordingGaps(from, to, [{ start: new Date("2026-01-02T00:30:00.000Z"), end: new Date("2026-01-02T01:00:00.000Z") }]);
    expect(gaps).toHaveLength(2);
  });

  it("keeps one person on one track and ignores a line the path misses", () => {
    const start = new Date("2026-01-01T00:00:00.000Z");
    const tracks = associateTracks([
      box(0, 0.1, start),
      box(0, 0.7, start),
      box(1, 0.12, new Date(start.getTime() + 200)),
      box(1, 0.72, new Date(start.getTime() + 200)),
    ]);
    expect(tracks).toHaveLength(2);
    expect(tracks.every((track) => track.points.length === 2)).toBe(true);

    const missed = detectCrossings(
      [
        {
          trackKey: "t1",
          points: [
            { sequence: 0, ptsSeconds: 0, sourceTimestamp: start, x: 0.2, y: 0.1 },
            { sequence: 1, ptsSeconds: 1, sourceTimestamp: new Date(start.getTime() + 1000), x: 0.8, y: 0.1 },
          ],
        },
      ],
      { line: { x1: 0.5, y1: 0.4, x2: 0.5, y2: 0.6 }, entryDirection: "negative" },
    );
    expect(missed).toEqual([]);

    const crossed = detectCrossings(
      [
        {
          trackKey: "t1",
          points: [
            { sequence: 0, ptsSeconds: 0, sourceTimestamp: start, x: 0.2, y: 0.5 },
            { sequence: 1, ptsSeconds: 0.1, sourceTimestamp: new Date(start.getTime() + 100), x: 0.5, y: 0.5 },
            { sequence: 2, ptsSeconds: 0.2, sourceTimestamp: new Date(start.getTime() + 200), x: 0.8, y: 0.5 },
            { sequence: 3, ptsSeconds: 0.4, sourceTimestamp: new Date(start.getTime() + 400), x: 0.85, y: 0.5 },
            { sequence: 4, ptsSeconds: 0.6, sourceTimestamp: new Date(start.getTime() + 600), x: 0.2, y: 0.5 },
          ],
        },
      ],
      { line: { x1: 0.5, y1: 0, x2: 0.5, y2: 1 }, entryDirection: "negative" },
    );
    expect(crossed.map((crossing) => crossing.direction)).toEqual(["entry", "exit"]);
  });

  it("leaves duration empty when an exit has no single entry", () => {
    const entered = new Date("2026-01-01T00:00:00.000Z");
    const second = new Date("2026-01-01T00:01:00.000Z");
    const exited = new Date("2026-01-01T00:02:00.000Z");
    const ambiguous = correlateVisits(
      [
        event("a", "entered", entered, "shared"),
        event("b", "entered", second, "shared"),
        event("c", "exited", exited, "shared"),
      ],
      3600,
    );
    expect(ambiguous.filter((visit) => visit.status === "closed")).toHaveLength(0);
    expect(ambiguous.filter((visit) => visit.status === "needs_review")).toHaveLength(2);
    expect(ambiguous.find((visit) => visit.status === "incomplete")).toMatchObject({
      entryTimestamp: null,
      durationSeconds: null,
      exitTimestamp: exited,
    });

    const open = correlateVisits([event("a", "entered", entered)], 3600);
    expect(open).toEqual([
      expect.objectContaining({ status: "open", exitTimestamp: null, durationSeconds: null }),
    ]);
  });

  it("processes a recording into a visit and keeps the first pipeline active", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "visitspan-"));
    try {
      const clip = path.join(directory, "clip.mp4");
      await execFileAsync("ffmpeg", [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=160x120:rate=10:duration=2",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        clip,
      ]);
      const db = await getMongoDb();
      const organizationId = new ObjectId();
      const locationId = new ObjectId();
      const cameraId = new ObjectId();
      const sourceStart = new Date("2026-03-01T15:00:00.000Z");
      const registered = await registerVideoFile(db, { organizationId, locationId, cameraId, path: clip, sourceStart });
      const again = await registerVideoFile(db, {
        organizationId,
        locationId,
        cameraId,
        path: clip,
        sourceStart: new Date(0),
      });
      expect(registered.created).toBe(true);
      expect(again.created).toBe(false);
      expect(again.file._id.equals(registered.file._id)).toBe(true);
      expect(again.file.sourceStart.toISOString()).toBe(sourceStart.toISOString());
      expect(registered.file.checksumSha256).toHaveLength(64);

      const boundary = { line: { x1: 0.5, y1: 0, x2: 0.5, y2: 1 }, entryDirection: "negative" as const };
      const created = await createProcessingJob(db, {
        organizationId,
        videoFileId: registered.file._id,
        pipelineVersion: "1",
        samplingFps: 5,
        boundary,
        kind: "video",
        emitEvents: false,
        status: "blocked",
      });
      const duplicate = await createProcessingJob(db, {
        organizationId,
        videoFileId: registered.file._id,
        pipelineVersion: "1",
        samplingFps: 1,
        boundary,
        kind: "video",
      });
      expect(duplicate.created).toBe(false);
      expect(duplicate.job.samplingFps).toBe(5);

      const detector = scriptedDetector("scripted", "test", (frame) => [crossingDemoBox(frame.ptsSeconds)]);
      const firstStages = await stageJobs(db, {
        organizationId,
        videoFileId: registered.file._id,
        pipelineVersion: "1",
        boundary,
        duration: registered.file.durationSeconds ?? 2,
      });
      await runStages(db, detector, directory, firstStages, created.job._id);

      const frames = await listFrameIndex(db, firstStages.extract);
      expect(frames.length).toBeGreaterThan(1);
      const offGrid = frames.find((frame) => Math.abs(frame.ptsSeconds - frame.sequence / 5) > 0.05);
      expect(offGrid).toBeTruthy();
      for (const frame of frames) {
        expect(frame.sourceTimestamp.toISOString()).toBe(sourceTimestamp(sourceStart, frame.ptsSeconds).toISOString());
        expect(frame.imagePath).toBeTruthy();
      }

      const infer = await findProcessingJob(db, created.job._id);
      expect(infer?.status).toBe("completed");
      expect(infer?.active).toBe(true);
      expect(infer?.detectorName).toBe("scripted");
      const visits = await listActiveVisits(db, organizationId, locationId);
      expect(visits).toHaveLength(1);
      const visit = visits[0];
      expect(visit?.status).toBe("closed");
      expect(visit?.personId).toBeNull();
      expect(visit?.entryTimestamp).toBeInstanceOf(Date);
      expect(visit?.exitTimestamp).toBeInstanceOf(Date);
      expect(visit?.durationSeconds).toBe(
        ((visit?.exitTimestamp?.getTime() ?? 0) - (visit?.entryTimestamp?.getTime() ?? 0)) / 1000,
      );
      expect(visit?.durationSeconds).toBeGreaterThan(0);

      const secondInfer = await createProcessingJob(db, {
        organizationId,
        videoFileId: registered.file._id,
        pipelineVersion: "2",
        samplingFps: 5,
        boundary,
        kind: "video",
        emitEvents: false,
        status: "blocked",
      });
      const secondStages = await stageJobs(db, {
        organizationId,
        videoFileId: registered.file._id,
        pipelineVersion: "2",
        boundary,
        duration: registered.file.durationSeconds ?? 2,
      });
      await runStages(db, detector, directory, secondStages, secondInfer.job._id);
      const secondJob = await findProcessingJob(db, secondInfer.job._id);
      expect(secondJob?.active).toBe(false);
      const active = await listActiveVisits(db, organizationId, locationId);
      expect(active.map((item) => item.processingJobId.toHexString())).toEqual([firstStages.correlate.toHexString()]);
      expect(await db.collection(VideoCollections.visits).countDocuments({ processingJobId: secondStages.correlate })).toBe(1);
      expect(await db.collection(VideoCollections.events).countDocuments({ processingJobId: firstStages.consolidate, personId: { $ne: null } })).toBe(0);

      let faceRan = false;
      const skipped = await createProcessingJob(db, {
        organizationId,
        videoFileId: registered.file._id,
        pipelineVersion: "identity-off",
        samplingFps: 5,
        boundary,
        kind: "video",
        emitEvents: false,
        status: "blocked",
        snapshot: {
          samplingFps: 5,
          segmentDurationSeconds: 300,
          overlapSeconds: 5,
          identityEnabled: false,
          detection: { strategy: "single", providers: [{ name: "scripted-crossing", model: "scripted" }] },
          tracking: { provider: "iou" },
          faceDetection: { provider: "none" },
          recognition: { provider: "none" },
          reid: { provider: "none" },
        },
      });
      const skippedStages = await stageJobs(db, {
        organizationId,
        videoFileId: registered.file._id,
        pipelineVersion: "identity-off",
        boundary,
        duration: registered.file.durationSeconds ?? 2,
        snapshot: skipped.job.snapshot,
      });
      await runProcessingJob(db, skippedStages.extract, null, { artifactRoot: directory });
      await runProcessingJob(db, skipped.job._id, null, {
        artifactRoot: directory,
        detectors: { "scripted-crossing": detector, "scripted-alt": scriptedDetector("scripted-alt", "2", (frame) => [crossingDemoBox(frame.ptsSeconds)]) },
        onFaceStage: () => {
          faceRan = true;
        },
      });
      expect(faceRan).toBe(false);
      const named = await findProcessingJob(db, skipped.job._id);
      expect(named?.detectorName).toBe("scripted");
      expect(named?.active).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("merges overlapping segment tracks into one crossing", async () => {
    const db = await getMongoDb();
    const organizationId = new ObjectId();
    const locationId = new ObjectId();
    const cameraId = new ObjectId();
    const videoFileId = new ObjectId();
    const start = new Date("2026-04-01T12:00:00.000Z");
    const boundary = { line: { x1: 0.5, y1: 0, x2: 0.5, y2: 1 }, entryDirection: "negative" as const };
    await db.collection(VideoCollections.files).insertOne({
      _id: videoFileId,
      organizationId,
      locationId,
      cameraId,
      checksumSha256: "d".repeat(64),
      storageKey: "recordings/unused.mp4",
      byteSize: 1,
      sourceStart: start,
      sourceEnd: new Date(start.getTime() + 4000),
      durationSeconds: 4,
      codec: "h264",
      width: 160,
      height: 120,
      frameRate: 5,
      immutable: true,
      status: "ready",
      createdAt: start,
    });
    const first = new ObjectId();
    const second = new ObjectId();
    const shared = {
      organizationId,
      locationId,
      cameraId,
      videoFileId,
      pipelineVersion: "segments",
      samplingFps: 5,
      boundary,
      maxVisitSeconds: 16 * 60 * 60,
      status: "completed",
      active: false,
      attempt: 1,
      error: null,
      detectorName: "scripted",
      detectorVersion: "1",
      result: null,
      createdAt: start,
      startedAt: start,
      completedAt: start,
      kind: "video",
      emitEvents: false,
    };
    await db.collection(VideoCollections.jobs).insertMany([
      { ...shared, _id: first, segmentIndex: 0, segmentStartSeconds: 0, segmentEndSeconds: 2 },
      { ...shared, _id: second, segmentIndex: 1, segmentStartSeconds: 2, segmentEndSeconds: 4 },
    ]);
    await db.collection(VideoCollections.tracks).insertMany([
      {
        _id: new ObjectId(),
        organizationId,
        locationId,
        cameraId,
        videoFileId,
        processingJobId: first,
        pipelineVersion: "segments",
        trackKey: "t1",
        linkKey: "track:t1",
        points: [
          { sequence: 0, ptsSeconds: 0, sourceTimestamp: start, x: 0.2, y: 0.5 },
          { sequence: 1, ptsSeconds: 1, sourceTimestamp: new Date(start.getTime() + 1000), x: 0.4, y: 0.5 },
        ],
        startedAt: start,
        endedAt: new Date(start.getTime() + 1000),
      },
      {
        _id: new ObjectId(),
        organizationId,
        locationId,
        cameraId,
        videoFileId,
        processingJobId: second,
        pipelineVersion: "segments",
        trackKey: "t9",
        linkKey: "track:t9",
        points: [
          { sequence: 2, ptsSeconds: 1.2, sourceTimestamp: new Date(start.getTime() + 1200), x: 0.42, y: 0.5 },
          { sequence: 3, ptsSeconds: 2, sourceTimestamp: new Date(start.getTime() + 2000), x: 0.8, y: 0.5 },
        ],
        startedAt: new Date(start.getTime() + 1200),
        endedAt: new Date(start.getTime() + 2000),
      },
    ]);
    const consolidate = await createProcessingJob(db, {
      organizationId,
      videoFileId,
      pipelineVersion: "segments",
      samplingFps: 5,
      segmentIndex: -1,
      segmentStartSeconds: 0,
      segmentEndSeconds: 4,
      boundary,
      kind: "consolidate",
      emitEvents: true,
      snapshot: {
        samplingFps: 5,
        segmentDurationSeconds: 2,
        overlapSeconds: 5,
        identityEnabled: false,
        detection: { strategy: "single", providers: [{ name: "scripted-crossing", model: "scripted" }] },
        tracking: { provider: "iou" },
        faceDetection: { provider: "none" },
        recognition: { provider: "none" },
        reid: { provider: "none" },
      },
    });
    await runProcessingJob(db, consolidate.job._id, null);
    const events = await db.collection(VideoCollections.events).find({ processingJobId: consolidate.job._id }).toArray();
    expect(events).toHaveLength(1);
    expect(events[0]?.eventType).toBe("entered");
    expect(events[0]?.trackKey).toBe("t1");
  });
});

async function stageJobs(
  db: Awaited<ReturnType<typeof getMongoDb>>,
  input: {
    organizationId: ObjectId;
    videoFileId: ObjectId;
    pipelineVersion: string;
    boundary: { line: { x1: number; y1: number; x2: number; y2: number }; entryDirection: "positive" | "negative" };
    duration: number;
    snapshot?: PipelineSnapshot;
  },
) {
  const shared = {
    organizationId: input.organizationId,
    videoFileId: input.videoFileId,
    pipelineVersion: input.pipelineVersion,
    samplingFps: 5,
    boundary: input.boundary,
    ...(input.snapshot ? { snapshot: input.snapshot } : {}),
  };
  const extract = await createProcessingJob(db, { ...shared, kind: "extract", emitEvents: false, status: "queued" });
  const consolidate = await createProcessingJob(db, {
    ...shared,
    kind: "consolidate",
    segmentIndex: -1,
    segmentStartSeconds: 0,
    segmentEndSeconds: input.duration,
    emitEvents: true,
    status: "blocked",
  });
  const correlate = await createProcessingJob(db, {
    ...shared,
    kind: "correlate",
    segmentIndex: -3,
    segmentStartSeconds: 0,
    segmentEndSeconds: input.duration,
    emitEvents: true,
    status: "blocked",
  });
  const review = await createProcessingJob(db, {
    ...shared,
    kind: "review",
    segmentIndex: -4,
    segmentStartSeconds: 0,
    segmentEndSeconds: input.duration,
    emitEvents: false,
    status: "blocked",
  });
  return {
    extract: extract.job._id,
    consolidate: consolidate.job._id,
    correlate: correlate.job._id,
    review: review.job._id,
  };
}

async function runStages(
  db: Awaited<ReturnType<typeof getMongoDb>>,
  detector: ReturnType<typeof scriptedDetector>,
  directory: string,
  stages: { extract: ObjectId; consolidate: ObjectId; correlate: ObjectId; review: ObjectId },
  inferId: ObjectId,
) {
  await runProcessingJob(db, stages.extract, detector, { artifactRoot: directory });
  await runProcessingJob(db, stages.extract, detector, { artifactRoot: directory });
  await runProcessingJob(db, inferId, detector, { artifactRoot: directory });
  await runProcessingJob(db, stages.consolidate, null);
  await runProcessingJob(db, stages.correlate, null);
  await runProcessingJob(db, stages.review, null);
}

function box(sequence: number, x: number, sourceTimestamp: Date) {
  return {
    sequence,
    ptsSeconds: sequence / 5,
    sourceTimestamp,
    x,
    y: 0.4,
    width: 0.1,
    height: 0.2,
    confidence: 0.9,
  };
}

function event(id: string, eventType: "entered" | "exited", sourceTimestamp: Date, linkKey: string | null = null) {
  return {
    id,
    locationId: "loc",
    personId: null,
    linkKey,
    eventType,
    sourceTimestamp,
    confidence: 0.9,
  };
}
