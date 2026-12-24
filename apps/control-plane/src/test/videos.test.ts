import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { diagnosticMedia, diagnosticRecordings, diagnosticRun, diagnosticSamples } from "@/lib/features/video-processing/diagnostics";
import { createCamera } from "@/lib/modules/premises/cameras";
import { createLocation } from "@/lib/modules/premises/locations";
import { listVideos, processVideo, reprocessVideo, uploadVideos } from "@/lib/modules/premises/videos";
import { actingCookie, freshOrg, jsonRequest } from "@/test/helpers";

const execFileAsync = promisify(execFile);
const line = [{ name: "Entrance line", kind: "line", points: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }], entryDirection: "positive" }];

describe("recordings", () => {
  it("uses each uploaded video's last-modified time when embedded metadata is missing", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "visitspan-upload-"));
    const org = await freshOrg("recording-timestamps");
    const location = await createLocation(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/locations`, org.cookie, "POST", { name: "Lobby", timezone: "UTC" }),
      org.orgId,
    );
    const camera = await createCamera(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/cameras`, org.cookie, "POST", {
        locationId: (await location.json()).location.id,
        name: "Lobby camera",
        role: "entrance",
        source: "file",
        storageKey: "recordings/lobby",
      }),
      org.orgId,
    );
    const cameraId = (await camera.json()).camera.id as string;
    const embedded = "2026-03-01T15:00:00.000Z";
    const quickTime = "2026-03-01T08:30:00-0500";
    const firstModified = "2026-03-02T15:00:00.000Z";
    const secondModified = "2026-03-03T15:00:00.000Z";
    const thirdModified = "2026-03-04T15:00:00.000Z";
    const fourthModified = "2026-03-05T15:00:00.000Z";
    const first = path.join(directory, "first.mp4");
    const second = path.join(directory, "second.mp4");
    const third = path.join(directory, "third.mp4");
    const fourth = path.join(directory, "fourth.mov");
    await makeClip(first, 1);
    await makeClip(second, 2, [`creation_time=${embedded}`]);
    await makeClip(third, 3, ["com.apple.quicktime.creationdate=2026-03-01"]);
    await makeClip(fourth, 4, [`creation_time=${embedded}`, `com.apple.quicktime.creationdate=${quickTime}`]);

    const form = new FormData();
    form.set("cameraId", cameraId);
    const uploads = [[first, firstModified], [second, secondModified], [third, thirdModified], [fourth, fourthModified]] as const;
    for (const [clip, modified] of uploads) {
      form.append("file", new File([new Uint8Array(await readFile(clip))], path.basename(clip)));
      form.append("fileLastModified", modified);
    }
    const response = await uploadVideos(uploadRequest(org.orgId, org.cookie, form), org.orgId);
    expect(response.status).toBe(201);
    expect((await response.json()).items).toMatchObject([
      { originalName: "first.mp4", sourceStart: firstModified, directionCount: { status: "queued" } },
      { originalName: "second.mp4", sourceStart: embedded },
      { originalName: "third.mp4", sourceStart: thirdModified },
      { originalName: "fourth.mov", sourceStart: "2026-03-01T13:30:00.000Z" },
    ]);
  });

  it("queues door counting without a line and shows workspace members the diagnostics", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "visitspan-upload-"));
    const clip = path.join(directory, "door.mp4");
    await makeClip(clip, 2, ["creation_time=2026-02-28T15:00:00.000Z"]);
    const org = await freshOrg("recordings");
    const location = await createLocation(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/locations`, org.cookie, "POST", {
        name: "Lobby",
        timezone: "UTC",
      }),
      org.orgId,
    );
    const locationId = (await location.json()).location.id as string;
    const plain = await createCamera(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/cameras`, org.cookie, "POST", {
        locationId,
        name: "Side door",
        role: "entrance",
        source: "file",
        storageKey: "recordings/side",
      }),
      org.orgId,
    );
    const plainId = (await plain.json()).camera.id as string;
    const gated = await createCamera(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/cameras`, org.cookie, "POST", {
        locationId,
        name: "Front door",
        role: "entrance",
        source: "file",
        storageKey: "recordings/front",
        zones: line,
      }),
      org.orgId,
    );
    const cameraId = (await gated.json()).camera.id as string;
    const bytes = await readFile(clip);
    const blocked = await uploadVideos(multipart(org.orgId, org.cookie, plainId, bytes), org.orgId);
    expect(blocked.status).toBe(201);
    const blockedBody = await blocked.json();
    const blockedId = blockedBody.items[0].id as string;
    expect(blockedBody.items[0].created).toBe(true);
    expect(blockedBody.items[0].sourceStart).toBe("2026-03-01T15:00:00.000Z");
    expect(blockedBody.items[0].directionCount).toMatchObject({ status: "queued", olderVersion: false });
    const duplicate = await uploadVideos(multipart(org.orgId, org.cookie, plainId, bytes), org.orgId);
    expect(duplicate.status).toBe(201);
    const duplicateBody = await duplicate.json();
    expect(duplicateBody.items[0].id).toBe(blockedId);
    expect(duplicateBody.items[0].created).toBe(false);
    const missingLine = await processVideo(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${blockedId}/process`, org.cookie, "POST"),
      org.orgId,
      blockedId,
    );
    expect(missingLine.status).toBe(202);
    expect((await missingLine.json()).video.directionCount.status).toBe("queued");

    const countUpload = await uploadVideos(multipart(org.orgId, org.cookie, plainId, bytes, "direction-count"), org.orgId);
    expect(countUpload.status).toBe(201);
    const countBody = (await countUpload.json()).items[0];
    expect(countBody).toMatchObject({ id: blockedId, jobs: [], directionCount: { status: "queued" } });
    const db = await getMongoDb();
    const counts = db.collection(VideoCollections.jobs);
    const countFilter = { videoFileId: new ObjectId(blockedId), kind: "direction-count" };
    expect(await counts.countDocuments(countFilter)).toBe(1);
    await counts.updateOne(countFilter, { $set: { status: "failed", error: "Model unavailable" } });
    const retry = await processVideo(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${blockedId}/process`, org.cookie, "POST", { mode: "direction-count" }),
      org.orgId,
      blockedId,
    );
    expect(retry.status).toBe(202);
    expect((await retry.json()).video.directionCount.status).toBe("queued");
    expect(await counts.countDocuments(countFilter)).toBe(1);
    await counts.updateOne(countFilter, { $set: { status: "completed", result: { enteredCount: 0, leftCount: 2 } } });
    const listed = await listVideos(jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos`, org.cookie, "GET"), org.orgId);
    expect((await listed.json()).items[0].directionCount).toEqual({
      status: "completed", entered: 0, left: 2, error: null, olderVersion: false,
    });
    const reprocessRoute = `http://localhost/api/orgs/${org.orgId}/videos/${blockedId}/reprocess`;
    const rerunCount = () => reprocessVideo(
      jsonRequest(reprocessRoute, org.cookie, "POST", { mode: "direction-count" }), org.orgId, blockedId,
    );
    const doorRerun = await rerunCount();
    expect(doorRerun.status).toBe(202);
    expect((await doorRerun.json()).video.directionCount.status).toBe("queued");
    expect((await rerunCount()).status).toBe(202);
    expect(await counts.countDocuments(countFilter)).toBe(2);
    expect(await counts.findOne({ ...countFilter, status: "completed" })).toMatchObject({ result: { leftCount: 2 } });

    const uploaded = await uploadVideos(multipart(org.orgId, org.cookie, cameraId, bytes, "line-crossing"), org.orgId);
    expect(uploaded.status).toBe(201);
    const requestId = uploaded.headers.get("x-request-id");
    expect(requestId).toBeTruthy();
    expect(await db.collection(VideoCollections.jobs).countDocuments({ organizationId: new ObjectId(org.orgId), requestId })).toBeGreaterThan(0);
    const uploadedBody = await uploaded.json();
    const videoId = uploadedBody.items[0].id as string;
    expect(uploadedBody.items[0].originalName).toBe("door.mp4");
    expect(uploadedBody.items[0].created).toBe(true);
    const first = await processVideo(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${videoId}/process`, org.cookie, "POST", { mode: "line-crossing" }),
      org.orgId,
      videoId,
    );
    expect(first.status).toBe(202);
    const queued = await first.json();
    expect(queued.video.originalName).toBe("door.mp4");
    expect(queued.video.jobs.length).toBeGreaterThan(0);
    expect(queued.video.jobs.every((job: { status: string }) => job.status === "queued" || job.status === "blocked")).toBe(true);

    const route = `http://localhost/api/orgs/${org.orgId}/processing/${videoId}`;
    const admin = await actingCookie(org.orgId, "org_admin");
    expect((await diagnosticMedia(jsonRequest(route, "", "GET"), org.orgId, videoId)).status).toBe(401);
    const outsider = await freshOrg("another-region");
    expect((await diagnosticMedia(jsonRequest(route, outsider.cookie, "GET"), org.orgId, videoId)).status).toBe(403);
    const memberRole = await db.collection("roles").findOne({ name: "org_member" });
    expect(memberRole).toBeTruthy();
    await db.collection("memberships").updateOne(
      { organizationId: new ObjectId(org.orgId), teamId: null },
      { $set: { roleId: memberRole?._id } },
    );
    const checkout = fileURLToPath(new URL("../../../../", import.meta.url));
    await db.collection(VideoCollections.files).updateOne(
      { _id: new ObjectId(videoId) },
      { $set: { storageKey: path.relative(checkout, clip) } },
    );
    const media = await diagnosticMedia(jsonRequest(route, org.cookie, "GET", undefined, { range: "bytes=8-23" }), org.orgId, videoId);
    expect(media.status).toBe(206);
    expect(media.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await media.arrayBuffer())).toEqual(bytes.subarray(8, 24));
    const countJob = await counts.findOne(countFilter);
    const wrongJob = `${route}/samples?job=${countJob?._id}`;
    expect((await diagnosticSamples(jsonRequest(wrongJob, admin, "GET"), org.orgId, videoId)).status).toBe(404);

    await db.collection(VideoCollections.jobs).updateMany(
      { videoFileId: new ObjectId(videoId) },
      { $set: { status: "completed", completedAt: new Date() } },
    );
    const again = await processVideo(
      jsonRequest(`http://localhost/api/orgs/${org.orgId}/videos/${videoId}/process`, admin, "POST", { mode: "line-crossing" }),
      org.orgId,
      videoId,
    );
    expect(again.status).toBe(202);
    const rerun = await again.json();
    expect(rerun.video.jobs.some((job: { pipelineVersion: string; status: string }) => job.pipelineVersion.startsWith("manual-") && job.status === "queued")).toBe(true);

    const legacyOnly = await diagnosticRun(jsonRequest(route, org.cookie, "GET"), org.orgId, videoId);
    expect((await legacyOnly.json()).defaultVersion).toMatch(/^manual-/);
    const countResult = { frameCount: 2, trackCount: 3, crossingCount: 202, enteredCount: 200, leftCount: 2 };
    const diagnosticCount = await counts.insertOne({
      videoFileId: new ObjectId(videoId), organizationId: new ObjectId(org.orgId),
      kind: "direction-count", pipelineVersion: "door-camera-v3", status: "completed",
      createdAt: new Date(0),
      result: countResult,
      diagnosticsStage: "direction",
      attempt: 2,
    });
    const withCount = await diagnosticRun(jsonRequest(route, org.cookie, "GET"), org.orgId, videoId);
    const diagnostics = await withCount.json();
    expect(diagnostics.jobs[0].version).toMatch(/^manual-/);
    expect(diagnostics.defaultVersion).toBe("door-camera-v3");
    expect(diagnostics.passageCounts).toEqual({ unique: null, entered: 200, exited: 2 });
    expect(diagnostics.peakVisible).toBeNull();
    expect(diagnostics.crossings).toEqual([]);

    const box = { x: 0, y: 0, width: 0.2, height: 0.3, confidence: 0.9 };
    const frameScope = {
      organizationId: new ObjectId(org.orgId), videoFileId: new ObjectId(videoId), processingJobId: diagnosticCount.insertedId,
    };
    const assigned = [{ box: 0, track: "t1", decision: "entry" }];
    await db.collection(VideoCollections.diagnostics).insertMany([
      { ...frameScope, attempt: 1, sequence: 0, time: 1, boxes: [box, box, box], tracks: assigned },
      { ...frameScope, attempt: 2, sequence: 0, time: 0, boxes: [box, box], tracks: assigned },
      { ...frameScope, attempt: 2, sequence: 1, time: 0.125, boxes: [box], tracks: assigned },
    ]);
    const withFrames = await diagnosticRun(jsonRequest(route, org.cookie, "GET"), org.orgId, videoId);
    expect(await withFrames.json()).toMatchObject({ peakVisible: 2, passageCounts: { unique: null } });

    const start = Date.parse("2026-03-01T15:00:00.000Z");
    await db.collection(VideoCollections.crossings).insertMany(Array.from({ length: 202 }, (_, index) => ({
      organizationId: new ObjectId(org.orgId),
      videoFileId: new ObjectId(videoId),
      processingJobId: diagnosticCount.insertedId,
      trackKey: index === 199 || index === 200 ? "t2" : "t1",
      direction: index < 200 ? "entry" : "exit",
      sourceTimestamp: new Date(start + (index + 1) * 10),
    })));
    const timestamped = await diagnosticRun(jsonRequest(route, org.cookie, "GET"), org.orgId, videoId);
    const completed = await timestamped.json();
    expect(completed.version).toBe("door-camera-v3");
    expect(completed.recording).toMatchObject({
      sourceStart: "2026-03-01T15:00:00.000Z",
      sourceEnd: "2026-03-01T15:00:02.000Z",
    });
    expect(completed.passageCounts).toEqual({ unique: 2, entered: 200, exited: 2 });
    expect(completed.crossings).toHaveLength(200);
    expect(completed.moreCrossings).toBe(true);
    expect(completed.crossings[0]).toMatchObject({
      track: "t1", direction: "entry", time: 0.01, timestamp: "2026-03-01T15:00:00.010Z",
      trackTiming: { firstSeen: "2026-03-01T15:00:00.000Z", lastSeen: "2026-03-01T15:00:00.125Z" },
    });
    expect(completed.crossings[199]).toMatchObject({ track: "t2", trackTiming: null });

    const legacyJob = await counts.findOne({ videoFileId: frameScope.videoFileId, kind: "consolidate", status: "completed" });
    if (!legacyJob) throw new Error("Expected a completed consolidation job");
    const legacyScope = { ...frameScope, processingJobId: legacyJob._id };
    await db.collection(VideoCollections.tracks).insertOne({
      ...legacyScope, trackKey: "t1", startedAt: new Date(start + 250), endedAt: new Date(start + 1750),
    });
    await db.collection(VideoCollections.crossings).insertOne({
      ...legacyScope, trackKey: "t1", direction: "entry", sourceTimestamp: new Date(start + 1000),
    });
    const legacyRoute = `${route}?version=${encodeURIComponent(legacyJob.pipelineVersion)}`;
    const legacy = await diagnosticRun(jsonRequest(legacyRoute, org.cookie, "GET"), org.orgId, videoId);
    expect((await legacy.json()).crossings[0]).toMatchObject({
      track: "t1", time: 1,
      trackTiming: { firstSeen: "2026-03-01T15:00:00.250Z", lastSeen: "2026-03-01T15:00:01.750Z" },
    });

    const teamRole = await db.collection("roles").findOne({ name: "team_member" });
    const team = await db.collection("teams").findOne({ organizationId: new ObjectId(org.orgId) });
    expect(teamRole).toBeTruthy();
    expect(team).toBeTruthy();
    await db.collection("memberships").updateOne(
      { organizationId: new ObjectId(org.orgId), teamId: null },
      { $set: { roleId: teamRole?._id, teamId: team?._id } },
    );
    const listRoute = `http://localhost/api/orgs/${org.orgId}/processing?limit=1`;
    const teamList = await diagnosticRecordings(jsonRequest(listRoute, org.cookie, "GET"), org.orgId);
    expect(teamList.status).toBe(200);
    // A team member has no camera.view: they learn the organization's name, and nothing about its recordings.
    expect(await teamList.json()).toEqual({ organization: { id: org.orgId, name: expect.any(String) }, items: [], nextCursor: null });
    for (const watch of [diagnosticMedia, diagnosticRun, diagnosticSamples]) {
      expect((await watch(jsonRequest(route, org.cookie, "GET"), org.orgId, videoId)).status).toBe(403);
    }
    expect((await diagnosticRecordings(jsonRequest(listRoute, outsider.cookie, "GET"), org.orgId)).status).toBe(403);
  });
});

async function makeClip(clip: string, duration: number, metadata: string[] = []): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", `testsrc=size=160x120:rate=10:duration=${duration}`,
    "-pix_fmt", "yuv420p", "-c:v", "libx264",
    ...metadata.flatMap((tag) => ["-metadata", tag]), "-movflags", "use_metadata_tags",
    clip,
  ]);
}

function multipart(orgId: string, cookie: string, cameraId: string, bytes: Buffer, mode?: string): Request {
  const form = new FormData();
  form.set("cameraId", cameraId);
  if (mode) form.set("mode", mode);
  form.set("sourceStart", "2026-03-01T15:00:00.000Z");
  form.set("file", new File([new Uint8Array(bytes)], "door.mp4", { type: "video/mp4" }));
  return uploadRequest(orgId, cookie, form);
}

function uploadRequest(orgId: string, cookie: string, form: FormData): Request {
  return new Request(`http://localhost/api/orgs/${orgId}/videos`, {
    method: "POST",
    headers: { cookie },
    body: form,
  });
}
