import { ObjectId, type Db } from "mongodb";
import { afterEach, describe, expect, it } from "vitest";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { countAgain, getProcessing, processingMedia, processingSamples } from "@/lib/modules/admin/processing";
import { getAccess } from "@/lib/modules/organization/service";
import { actingCookie, adminCookie, jsonRequest } from "@/test/helpers";
import { at, property } from "@/test/property";

const base = "http://localhost/api/admin/processing";
const get = async (cookie: string, id: ObjectId | string, query = "") => {
  const response = await getProcessing(jsonRequest(`${base}/${id}${query}`, cookie, "GET"), String(id));
  return { status: response.status, body: await response.json() };
};
const check = (body: { checks: { id: string }[] }, id: string) => body.checks.find((item) => item.id === id);

/** Ten minutes at the door with one entry, and everything the worker saves about it. */
async function counted() {
  const p = await property();
  const id = await p.counted(await p.door(), at("09:00"), at("09:10"), [["09:01", "entry"]]);
  await p.db.collection(VideoCollections.files).updateOne({ _id: id }, { $set: {
    originalName: "Secret guest.mp4", durationSeconds: 1, frameRate: 25, codec: "h264", width: 640, height: 360, startFrom: "video",
  } });
  const job = (await p.db.collection(VideoCollections.jobs).findOne({ videoFileId: id }))!;
  await p.db.collection(VideoCollections.jobs).updateOne({ _id: job._id }, { $set: {
    attempt: 1, samplingFps: 2, diagnosticsStage: "direction", detectorName: "opencv-yolox", detectorVersion: "2022nov",
    startedAt: at("10:00"), completedAt: new Date(at("10:00").getTime() + 10_000), "result.frameCount": 2, "result.trackCount": 2,
    stageTimes: Object.fromEntries([["prepare", 0], ["detect", 1], ["track", 8], ["direction", 9]].map(([stage, seconds]) => [stage, new Date(at("10:00").getTime() + Number(seconds) * 1000)])),
  } });
  const box = { x: 0.1, y: 0.2, width: 0.1, height: 0.3, confidence: 0.9 };
  const frame = (sequence: number, tracks: object[]) => ({
    organizationId: p.organizationId, videoFileId: id, processingJobId: job._id, attempt: 1, sequence, time: sequence / 2, boxes: [box, box], tracks,
  });
  await p.db.collection(VideoCollections.diagnostics).insertMany([
    frame(0, [{ box: 0, track: "t0", decision: "Entered" }, { box: 1, track: "t1", decision: "Too few observations" }]),
    frame(1, [{ box: 0, track: "t0", decision: "Entered" }]),
  ]);
  return { ...p, id, jobId: job._id };
}

const change = (db: Db, id: ObjectId, fields: object) => db.collection(VideoCollections.jobs).updateOne({ _id: id }, { $set: fields });

afterEach(resetRateLimiter);

describe("video processing, for superadmins", () => {
  it("shows a finished run: stages, input, settings, checks and uncounted tracks", async () => {
    const p = await counted();
    const { body } = await get(await adminCookie(), p.id);
    expect(body.verdict).toMatchObject({ state: "done" });
    expect(body.recording).toMatchObject({ codec: "h264", frameRate: 25, startFrom: "video", organization: "Traffic" });
    expect(body.jobs[0]).toMatchObject({
      model: "opencv-yolox", modelVersion: "2022nov", samplingFps: 2, seconds: 10,
      stages: [["prepare", 1], ["detect", 7], ["track", 1], ["direction", 1]].map(([id, seconds]) => ({ id, state: "completed", seconds })),
    });
    expect(["totals", "sampled", "saved", "people"].map((id) => [id, (check(body, id) as { state?: string })?.state]))
      .toEqual([["totals", "ok"], ["sampled", "ok"], ["saved", "ok"], ["people", "ok"]]);
    expect(body.decisions).toEqual([{ decision: "Entered", tracks: 1 }, { decision: "Too few observations", tracks: 1 }]);

    // A total that the saved passages do not support, and samples that are missing.
    await change(p.db, p.jobId, { "result.enteredCount": 3, "result.frameCount": 1 });
    await p.db.collection(VideoCollections.files).updateOne({ _id: p.id }, { $set: { durationSeconds: 60 } });
    const wrong = (await get(await adminCookie(), p.id)).body;
    for (const id of ["totals", "sampled", "saved"]) expect(check(wrong, id)).toMatchObject({ state: "problem" });
  });

  it("explains a failure in plain words, next to the worker's own message", async () => {
    const p = await counted();
    await change(p.db, p.jobId, { status: "failed", result: null, error: "No video frames could be decoded", diagnosticsStage: "detect", stageTimes: { prepare: at("10:00"), detect: at("10:01") }, completedAt: at("10:02") });
    const admin = await adminCookie();
    const { body } = await get(admin, p.jobId); // The ID of a job opens its recording.
    expect(body.recording.id).toBe(String(p.id));
    expect(body.verdict).toMatchObject({ state: "failed", stage: "detect", title: expect.stringContaining("picture"), advice: expect.stringContaining("Export"), error: "No video frames could be decoded" });
    expect(body.jobs[0].stages).toEqual([
      { id: "prepare", state: "completed", seconds: 60 }, { id: "detect", state: "failed", seconds: 60 },
      { id: "track", state: "waiting", seconds: null }, { id: "direction", state: "waiting", seconds: null },
    ]);
    await change(p.db, p.jobId, { error: "Could not open rtsp://viewer:hunter2@10.0.0.4/door" });
    expect(JSON.stringify((await get(admin, p.id)).body)).not.toContain("hunter2");

    await p.db.collection(VideoCollections.files).updateOne({ _id: p.id }, { $set: { status: "unsupported", unsupportedReason: "moov atom not found" } });
    await p.db.collection(VideoCollections.jobs).deleteMany({ videoFileId: p.id });
    expect((await get(admin, p.id)).body.verdict).toMatchObject({ state: "failed", error: "moov atom not found" });
    expect((await get(admin, String(new ObjectId()))).status).toBe(404);
  });

  it("opens the footage and the names only with a role that sees cameras", async () => {
    const p = await counted();
    const samples = `?job=${p.jobId}`;
    const open = async (cookie: string) => [
      (await processingSamples(jsonRequest(`${base}/${p.id}/samples${samples}`, cookie, "GET"), String(p.id))).status,
      // The file does not exist in this test, so "not found" means the door was open.
      (await processingMedia(jsonRequest(`${base}/${p.id}/media`, cookie, "GET"), String(p.id))).status,
    ];
    const admin = await adminCookie();
    const locked = (await get(admin, p.id)).body;
    expect(locked.footage).toBe(false);
    expect(JSON.stringify(locked)).not.toMatch(/Secret guest|Door /);
    expect(await open(admin)).toEqual([403, 403]);
    expect(await open(await actingCookie(p.orgId, "team_member"))).toEqual([403, 403]);
    expect(await open(await actingCookie((await property()).orgId, "org_admin"))).toEqual([403, 403]);

    const acting = await actingCookie(p.orgId, "viewer");
    expect((await get(acting, p.id)).body).toMatchObject({ footage: true, recording: { name: "Secret guest.mp4", camera: expect.stringMatching(/^Door /) } });
    const [seen, media] = await open(acting);
    expect(seen).toBe(200);
    expect(media).not.toBe(403);
    await p.db.collection(VideoCollections.files).updateOne({ _id: p.id }, { $set: { status: "deleted" } });
    expect((await get(acting, p.id)).body).toMatchObject({ footage: false, verdict: { state: "deleted" } });
    expect(await open(acting)).toEqual([404, 404]);
  });

  it("counts again as a new run, recorded, and only where that can work", async () => {
    const p = await counted();
    const admin = await adminCookie();
    const again = (cookie = admin) => countAgain(jsonRequest(`${base}/${p.id}/count`, cookie, "POST"), String(p.id));
    expect((await again(p.cookie)).status).toBe(403);
    expect((await again()).status).toBe(202);
    expect((await again()).status).toBe(409); // One is waiting already.
    const { body } = await get(admin, p.id);
    expect(body.jobs.map((job: { status: string }) => job.status)).toEqual(["queued", "completed"]);
    expect(body.verdict).toMatchObject({ state: "waiting" });
    // The earlier run stays, to compare with.
    expect((await get(admin, p.id, "?version=door-camera-v4")).body).toMatchObject({ version: "door-camera-v4", passageCounts: { entered: 1 } });
    expect(await p.db.collection("auditLogs").countDocuments({ organizationId: p.organizationId, action: "video.count", resourceId: String(p.id) })).toBe(1);
    await p.db.collection(VideoCollections.jobs).updateMany({ videoFileId: p.id }, { $set: { status: "completed" } });
    await p.db.collection("organizations").updateOne({ _id: p.organizationId }, { $set: { status: "suspended" } });
    expect((await again()).status).toBe(409);
  });

  it("refuses customers, whatever their role", async () => {
    const p = await counted();
    const id = String(p.id);
    const answers = await Promise.all([getProcessing, processingSamples, processingMedia].map((route) => route(jsonRequest(`${base}/${id}?job=${p.jobId}`, p.cookie, "GET"), id)));
    expect(answers.map((response) => response.status)).toEqual([403, 403, 403]);
    expect((await get("", p.id)).status).toBe(401);
  });

  it("tells people without org.view the organization's name and what they may do, and no settings", async () => {
    const p = await counted();
    const role = await p.db.collection("roles").findOne({ name: "team_member" });
    await p.db.collection("memberships").updateMany({ organizationId: p.organizationId }, { $set: { roleId: role!._id } });
    const response = await getAccess(jsonRequest(p.base, p.cookie, "GET"), p.orgId);
    expect(await response.json()).toEqual({ organization: { id: p.orgId, name: "Traffic" }, permissions: ["analytics.view", "location.view", "team.view"] });
  });
});
