import { access, mkdir, mkdtemp, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { runTool } from "@/lib/features/video-processing/media";
import { queueDirectionCount } from "@/lib/features/video-processing/direction-count";
import { runDailyRetention } from "@/lib/features/video-processing/retention/sweep";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { deleteVideo, uploadVideos } from "@/lib/modules/premises/videos";
import { freshOrg, jsonRequest } from "@/test/helpers";

let storage = "";
let artifacts = "";
beforeEach(async () => {
  storage = await mkdtemp(path.join(tmpdir(), "visitspan-storage-"));
  artifacts = await mkdtemp(path.join(tmpdir(), "visitspan-artifacts-"));
  vi.stubEnv("VIDEO_STORAGE_DIR", storage);
  vi.stubEnv("VIDEO_ARTIFACT_DIR", artifacts);
  await (await getMongoDb()).collection("maintenance").deleteMany({});
});
afterEach(() => vi.unstubAllEnvs());

const DERIVED = [VideoCollections.frames, VideoCollections.tracks, VideoCollections.crossings, VideoCollections.events, VideoCollections.visits, VideoCollections.findings, VideoCollections.diagnostics];

async function recording(organizationId: ObjectId, ageDays: number, retentionDays: number | null = null) {
  const db = await getMongoDb();
  const at = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
  const cameraId = new ObjectId();
  const _id = new ObjectId();
  const jobId = new ObjectId();
  const clip = path.join(storage, `${_id}.mp4`);
  const image = path.join(artifacts, jobId.toHexString(), "frame_1.jpg");
  await writeFile(clip, "clip");
  await mkdir(path.dirname(image));
  await writeFile(image, "frame");
  const base = { organizationId, locationId: new ObjectId(), cameraId };
  await db.collection("cameras").insertOne({ ...base, _id: cameraId, name: "Door", status: "active", retentionDays });
  await db.collection<VideoFileDoc>(VideoCollections.files).insertOne({
    ...base, _id, checksumSha256: _id.toHexString(), storageKey: clip, byteSize: 4, sourceStart: at, sourceEnd: at, durationSeconds: 1,
    codec: "h264", width: 1, height: 1, frameRate: 1, immutable: true, status: "ready", createdAt: at,
  });
  await db.collection(VideoCollections.jobs).insertOne({
    ...base, _id: jobId, videoFileId: _id, kind: "video", pipelineVersion: "1", segmentIndex: 0, status: "completed", createdAt: at,
  });
  for (const name of DERIVED) {
    await db.collection(name).insertOne({ ...base, videoFileId: _id, processingJobId: jobId, imagePath: image, trackKey: "t1", sourceTimestamp: at, entryTimestamp: at });
  }
  return { id: _id, clip, image };
}

async function left(organizationId: ObjectId): Promise<string[]> {
  const db = await getMongoDb();
  const names = [];
  for (const name of DERIVED) if (await db.collection(name).countDocuments({ organizationId })) names.push(name);
  return names;
}

const exists = (file: string) => access(file).then(() => true, () => false);

describe("removing recordings", () => {
  it("deletes the footage and everything made from it", async () => {
    const org = await freshOrg("remove");
    const organizationId = new ObjectId(org.orgId);
    const { id, clip, image } = await recording(organizationId, 0);
    const response = await deleteVideo(jsonRequest("http://localhost/api/x", org.cookie, "DELETE"), org.orgId, id.toHexString());
    expect(response.status).toBe(200);
    expect(await left(organizationId)).toEqual([]);
    expect(await (await getMongoDb()).collection(VideoCollections.jobs).countDocuments({ organizationId })).toBe(0);
    expect([await exists(clip), await exists(image)]).toEqual([false, false]);
  });

  it("applies retention once a day, keeps counts, and finishes an interrupted removal", async () => {
    const db = await getMongoDb();
    const org = await freshOrg("retain");
    const organizationId = new ObjectId(org.orgId);
    const old = await recording(organizationId, 10, 7); // The camera has a limit. The organization has none.
    const recent = await recording(organizationId, 1, 7);
    const interrupted = await recording(organizationId, 0);
    await db.collection(VideoCollections.files).updateOne({ _id: interrupted.id }, { $set: { status: "deleted" } });
    const stale = path.join(storage, ".incoming", "upload-old");
    await mkdir(stale, { recursive: true });
    await utimes(stale, new Date(0), new Date(0));

    const runs = await Promise.all([runDailyRetention(db), runDailyRetention(db), runDailyRetention(db)]);
    expect(runs.filter(Boolean)).toHaveLength(1);
    expect([await exists(old.clip), await exists(recent.clip), await exists(interrupted.clip), await exists(stale)]).toEqual([false, true, false, false]);
    const kept = async (name: string) => db.collection(name).countDocuments({ organizationId, videoFileId: old.id });
    expect([await kept(VideoCollections.tracks), await kept(VideoCollections.crossings), await kept(VideoCollections.events)]).toEqual([0, 1, 1]);

    await db.collection("organizations").updateOne({ _id: organizationId }, { $set: { "settings.retention": { videoDays: null, faceImageDays: null, embeddingDays: null, eventDays: 5 } } });
    expect(await runDailyRetention(db)).toBe(false);
    expect(await db.collection("maintenance").findOne({})).toMatchObject({ ranAt: expect.any(Date) });
    expect(await runDailyRetention(db, new Date(Date.now() + 25 * 60 * 60 * 1000))).toBe(true);
    expect([await kept(VideoCollections.crossings), await kept(VideoCollections.events)]).toEqual([0, 0]);
  });
});

describe("receiving uploads", () => {
  it("stops at the size limit and leaves nothing on disk", async () => {
    vi.stubEnv("VIDEO_UPLOAD_MAX_MB", "1");
    const org = await freshOrg("limit");
    const send = (headers: Record<string, string>) => {
      const form = new FormData();
      form.set("cameraId", new ObjectId().toHexString());
      form.set("file", new File([new Uint8Array(2 * 1024 * 1024)], "big.mp4"));
      return uploadVideos(new Request("http://localhost/api/x", { method: "POST", headers: { cookie: org.cookie, ...headers }, body: form }), org.orgId);
    };
    const sizes: Record<string, string>[] = [{}, { "content-length": "2097152" }];
    for (const headers of sizes) {
      const response = await send(headers);
      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toMatchObject({ code: "SIZE_LIMIT" });
    }
    expect(await readdir(path.join(storage, ".incoming")).catch(() => [])).toEqual([]);
  });

  it("refuses a form it cannot read", async () => {
    const org = await freshOrg("broken");
    const response = await uploadVideos(new Request("http://localhost/api/x", {
      method: "POST", headers: { cookie: org.cookie, "content-type": "multipart/form-data; boundary=x" }, body: "--x\r\nbroken",
    }), org.orgId);
    expect(response.status).toBe(400);
  });

  it("ends a media tool that takes too long", async () => {
    await expect(runTool(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], 1024, 200)).rejects.toThrow("took too long");
  });
});

it("gives a job a fresh set of tries when a person asks again", async () => {
  const db = await getMongoDb();
  const { id } = await recording(new ObjectId(), 0);
  const file = await db.collection<VideoFileDoc>(VideoCollections.files).findOne({ _id: id });
  const job = await queueDirectionCount(db, file!);
  await db.collection(VideoCollections.jobs).updateOne({ _id: job._id }, { $set: { status: "failed", claims: 3 } });
  expect(await queueDirectionCount(db, file!)).toMatchObject({ status: "queued", claims: 0 });
});
