import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { createCamera } from "@/lib/modules/premises/cameras";
import { createLocation } from "@/lib/modules/premises/locations";
import { videoResults } from "@/lib/modules/premises/results";
import { freshOrg, jsonRequest } from "@/test/helpers";

describe("processed results", () => {
  it("returns the finished run for a recording and leaves other runs out", async () => {
    const org = await freshOrg("results");
    const other = await freshOrg("results-other");
    const db = await getMongoDb();
    const organizationId = new ObjectId(org.orgId);
    const location = await createLocation(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/locations`, org.cookie, "POST", { name: "Lobby", timezone: "UTC" }),
      org.orgId,
    );
    const locationId = (await location.json()).location.id as string;
    const camera = await createCamera(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/cameras`, org.cookie, "POST", {
        locationId,
        name: "Front door",
        role: "entrance",
        source: "file",
        storageKey: "recordings/front",
      }),
      org.orgId,
    );
    const cameraId = (await camera.json()).camera.id as string;
    const now = new Date("2026-11-16T15:00:00.000Z");
    const videoId = new ObjectId();
    const otherVideoId = new ObjectId();
    const pendingVideoId = new ObjectId();
    const consolidateV1 = new ObjectId();
    const consolidateV2 = new ObjectId();
    const correlateV2 = new ObjectId();
    const reviewV2 = new ObjectId();
    const rerun = new ObjectId();
    const pendingConsolidate = new ObjectId();
    const pendingReview = new ObjectId();
    const entryId = new ObjectId();
    const exitId = new ObjectId();
    const oldEventId = new ObjectId();
    const otherEventId = new ObjectId();
    const pendingEventId = new ObjectId();
    const visitId = new ObjectId();
    const pendingVisitId = new ObjectId();
    const findingId = new ObjectId();

    await db.collection(VideoCollections.files).insertMany([
      file(videoId, organizationId, locationId, cameraId, "door.mp4", now),
      file(otherVideoId, organizationId, locationId, cameraId, "other.mp4", now),
      file(pendingVideoId, organizationId, locationId, cameraId, "pending.mp4", now),
    ]);
    await db.collection(VideoCollections.jobs).insertMany([
      job(consolidateV1, organizationId, videoId, "v1", "consolidate", "completed", new Date("2026-11-16T14:00:00.000Z"), { frameCount: 1, trackCount: 1, crossingCount: 1, eventCount: 1, visitCount: 0 }),
      job(new ObjectId(), organizationId, videoId, "v2", "extract", "completed", new Date("2026-11-16T15:00:00.000Z"), { frameCount: 4, trackCount: 0, crossingCount: 0, eventCount: 0, visitCount: 0 }),
      job(consolidateV2, organizationId, videoId, "v2", "consolidate", "completed", new Date("2026-11-16T15:01:00.000Z"), { frameCount: 0, trackCount: 2, crossingCount: 2, eventCount: 2, visitCount: 0 }),
      job(correlateV2, organizationId, videoId, "v2", "correlate", "completed", new Date("2026-11-16T15:02:00.000Z"), { frameCount: 0, trackCount: 0, crossingCount: 0, eventCount: 2, visitCount: 1 }),
      job(reviewV2, organizationId, videoId, "v2", "review", "completed", new Date("2026-11-16T15:03:00.000Z"), emptyResult()),
      job(rerun, organizationId, videoId, "v3", "review", "queued", new Date("2026-11-16T16:00:00.000Z"), null),
      job(pendingConsolidate, organizationId, pendingVideoId, "pending", "consolidate", "completed", now, emptyResult()),
      job(pendingReview, organizationId, pendingVideoId, "pending", "review", "running", now, null),
    ]);
    await db.collection(VideoCollections.events).insertMany([
      event(oldEventId, organizationId, locationId, cameraId, videoId, consolidateV1, "v1", "entered", "old", now),
      event(entryId, organizationId, locationId, cameraId, videoId, consolidateV2, "v2", "entered", "person-1", now, "pending_review"),
      event(exitId, organizationId, locationId, cameraId, videoId, consolidateV2, "v2", "exited", "person-1", new Date("2026-11-16T16:00:00.000Z")),
      event(otherEventId, organizationId, locationId, cameraId, otherVideoId, new ObjectId(), "v9", "entered", "other", now),
      event(pendingEventId, organizationId, locationId, cameraId, pendingVideoId, pendingConsolidate, "pending", "entered", "pending", now, "pending_review"),
    ]);
    await db.collection(VideoCollections.visits).insertMany([
      {
        _id: visitId,
        organizationId,
        locationId: new ObjectId(locationId),
        processingJobId: correlateV2,
        pipelineVersion: "v2",
        personId: null,
        entryEventId: entryId,
        exitEventId: exitId,
        entryTimestamp: now,
        exitTimestamp: new Date("2026-11-16T16:00:00.000Z"),
        durationSeconds: 3600,
        status: "closed",
        confidence: 0.9,
        createdAt: now,
      },
      {
        _id: pendingVisitId,
        organizationId,
        locationId: new ObjectId(locationId),
        processingJobId: pendingConsolidate,
        pipelineVersion: "pending",
        personId: null,
        entryEventId: pendingEventId,
        exitEventId: null,
        entryTimestamp: now,
        exitTimestamp: null,
        durationSeconds: null,
        status: "open",
        confidence: 0.4,
        createdAt: now,
      },
    ]);
    await db.collection(VideoCollections.findings).insertOne({
      _id: findingId,
      organizationId,
      locationId: new ObjectId(locationId),
      processingJobId: reviewV2,
      pipelineVersion: "v2",
      visitId: null,
      eventId: entryId,
      kind: "uncertain_match",
      reason: "Identity is uncertain",
      createdAt: now,
    });

    const response = await videoResults(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${videoId.toHexString()}/results`, org.cookie, "GET"),
      org.orgId,
      videoId.toHexString(),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.recording).toMatchObject({ originalName: "door.mp4", pipelineVersion: "v2", processingStatus: "ready", rerun: "running" });
    expect(body.summary).toMatchObject({ frames: 4, tracks: 2, crossings: 2, events: 2, visits: 1, findings: 1 });
    expect(body.events.map((item: { id: string }) => item.id)).toEqual([entryId.toHexString(), exitId.toHexString()]);
    expect(body.events[0]).toMatchObject({ videoFileId: videoId.toHexString(), identityStatus: "pending_review", eventType: "entered" });
    expect(body.visits[0]).toMatchObject({ id: visitId.toHexString(), status: "closed", durationSeconds: 3600 });
    expect(body.findings).toEqual([
      { id: findingId.toHexString(), kind: "uncertain_match", reason: "Identity is uncertain", visitId: null, eventId: entryId.toHexString() },
    ]);

    const pending = await videoResults(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${pendingVideoId.toHexString()}/results`, org.cookie, "GET"),
      org.orgId,
      pendingVideoId.toHexString(),
    );
    expect(pending.status).toBe(200);
    const pendingBody = await pending.json();
    expect(pendingBody.recording.processingStatus).toBe("running");
    expect(pendingBody.findings.map((item: { kind: string }) => item.kind)).toEqual(["missing_event", "uncertain_match"]);

    const absent = new ObjectId().toHexString();
    const missing = await videoResults(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${absent}/results`, org.cookie, "GET"),
      org.orgId,
      absent,
    );
    expect(missing.status).toBe(404);

    const foreign = await videoResults(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${videoId.toHexString()}/results`, other.cookie, "GET"),
      org.orgId,
      videoId.toHexString(),
    );
    expect(foreign.status).toBe(403);
  });
});

function file(id: ObjectId, organizationId: ObjectId, locationId: string, cameraId: string, originalName: string, now: Date) {
  return {
    _id: id,
    organizationId,
    locationId: new ObjectId(locationId),
    cameraId: new ObjectId(cameraId),
    checksumSha256: id.toHexString(),
    storageKey: `/tmp/${originalName}`,
    byteSize: 20,
    sourceStart: now,
    sourceEnd: now,
    durationSeconds: 12,
    codec: "h264",
    width: 160,
    height: 120,
    frameRate: 10,
    immutable: true as const,
    status: "ready" as const,
    originalName,
    createdAt: now,
  };
}

function emptyResult() {
  return { frameCount: 0, trackCount: 0, crossingCount: 0, eventCount: 0, visitCount: 0 };
}

function job(
  id: ObjectId,
  organizationId: ObjectId,
  videoFileId: ObjectId,
  pipelineVersion: string,
  kind: string,
  status: string,
  createdAt: Date,
  result: ReturnType<typeof emptyResult> | null,
) {
  return {
    _id: id,
    organizationId,
    locationId: new ObjectId(),
    cameraId: new ObjectId(),
    videoFileId,
    pipelineVersion,
    samplingFps: 5,
    segmentIndex: kind === "video" ? 0 : -1,
    segmentStartSeconds: 0,
    segmentEndSeconds: 12,
    boundary: { points: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }], entryDirection: "positive" },
    maxVisitSeconds: 86400,
    status,
    active: status === "completed",
    attempt: 1,
    error: null,
    detectorName: null,
    detectorVersion: null,
    kind,
    result,
    createdAt,
    startedAt: createdAt,
    completedAt: status === "completed" ? createdAt : null,
  };
}

function event(
  id: ObjectId,
  organizationId: ObjectId,
  locationId: string,
  cameraId: string,
  videoFileId: ObjectId,
  processingJobId: ObjectId,
  pipelineVersion: string,
  eventType: "entered" | "exited",
  trackKey: string,
  sourceTimestamp: Date,
  identityStatus = "unknown",
) {
  return {
    _id: id,
    organizationId,
    locationId: new ObjectId(locationId),
    cameraId: new ObjectId(cameraId),
    videoFileId,
    processingJobId,
    pipelineVersion,
    personId: null,
    trackKey,
    eventType,
    sourceTimestamp,
    confidence: 0.8,
    reviewStatus: identityStatus === "pending_review" ? "pending_review" : "unreviewed",
    identityStatus,
    createdAt: sourceTimestamp,
  };
}
