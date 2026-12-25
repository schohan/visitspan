import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { previewList, previewMedia, previewRecording } from "@/lib/features/video-processing/preview";
import { jsonRequest } from "@/test/helpers";
import { at, DAY, property, workday } from "@/test/property";

type Property = Awaited<ReturnType<typeof property>>;

async function list(p: Property, { period = DAY, cameraId, cookie = p.cookie }: { period?: string; cameraId?: ObjectId; cookie?: string } = {}) {
  const query = new URLSearchParams({ locationId: p.locationId.toHexString(), period, ...(cameraId ? { cameraId: cameraId.toHexString() } : {}) });
  const response = await previewList(jsonRequest(`${p.base}/preview?${query}`, cookie, "GET"), p.orgId);
  return { status: response.status, body: await response.json() };
}
async function open(p: Property, id: ObjectId, start = 0, cookie = p.cookie) {
  const response = await previewRecording(jsonRequest(`${p.base}/preview/${id}?start=${start}`, cookie, "GET"), p.orgId, id.toHexString());
  return { status: response.status, body: await response.json() };
}

describe("footage preview", () => {
  it("lists a period's playable recordings in order, with their counts", async () => {
    const p = await property();
    const [front, back] = [await p.door(), await p.door()];
    const later = await p.counted(front, at("12:00"), at("18:00"), workday.slice(3));
    const first = await p.counted(back, at("08:00"), at("12:00"), workday.slice(0, 3));
    const nextDay = await p.counted(front, at("08:00", "2026-10-11"), at("09:00", "2026-10-11"), []);
    const expired = await p.counted(front, at("07:00"), at("08:00"), []);
    await p.db.collection(VideoCollections.files).updateOne({ _id: expired }, { $set: { status: "deleted" } });

    const { body } = await list(p);
    expect(body.recordings).toEqual([
      expect.objectContaining({ id: first.toHexString(), start: at("08:00").toISOString(), count: "done", entries: 2, exits: 1 }),
      expect.objectContaining({ id: later.toHexString(), entries: 1, exits: 2 }),
    ]);
    expect(body.latest).toBe(at("08:00", "2026-10-11").toISOString());
    expect((await list(p, { cameraId: back })).body.recordings.map((item: { id: string }) => item.id)).toEqual([first.toHexString()]);
    expect((await list(p, { period: "2026-10-11" })).body.recordings.map((item: { id: string }) => item.id)).toEqual([nextDay.toHexString()]);
  });

  it("shows passages and people without any processing details", async () => {
    const p = await property();
    const id = await p.counted(await p.door(), at("09:00"), at("09:10"), [["09:01", "entry"], ["09:05", "exit"]]);
    const job = (await p.db.collection(VideoCollections.jobs).findOne({ videoFileId: id }))!;
    await p.db.collection(VideoCollections.jobs).updateOne({ _id: job._id }, { $set: { attempt: 2, diagnosticsStage: "direction" } });
    const box = { x: 0.1, y: 0.2, width: 0.1, height: 0.3, confidence: 0.91 };
    const frame = (attempt: number, sequence: number, time: number) => ({
      organizationId: p.organizationId, videoFileId: id, processingJobId: job._id, attempt, sequence, time,
      boxes: [box, { ...box, x: 0.6 }], tracks: [{ box: 0, track: "t0", decision: "Entered" }, { box: 1, track: "t9", decision: null }],
    });
    await p.db.collection(VideoCollections.diagnostics).insertMany([frame(1, 1, 60), frame(2, 1, 57), frame(2, 2, 60)]);

    const { body } = await open(p, id, 56);
    expect(body.passages).toEqual([{ time: 60, direction: "entry" }, { time: 300, direction: "exit" }]);
    const outline = { x: 0.1, y: 0.2, width: 0.1, height: 0.3 };
    expect(body.frames).toEqual([
      { time: 57, people: [{ ...outline, passage: null }, { ...outline, x: 0.6, passage: null }] },
      { time: 60, people: [{ ...outline, passage: "entry" }, { ...outline, x: 0.6, passage: null }] },
    ]);
    expect(JSON.stringify([body, (await list(p)).body])).not.toMatch(/track|confidence|version|model|stage|detector|attempt|job/i);
  });

  it("names only the problems a manager can fix", async () => {
    const p = await property();
    const [front, back] = [await p.door(), await p.door()];
    expect((await list(p)).body.problems).toEqual([
      expect.objectContaining({ kind: "no_recordings", cameraId: front.toHexString() }),
      expect.objectContaining({ kind: "no_recordings", cameraId: back.toHexString() }),
    ]);
    await p.counted(front, at("08:00"), at("18:00"), workday);
    const failed = await p.counted(back, at("08:00"), at("16:00"), []);
    const jobs = p.db.collection(VideoCollections.jobs);
    await jobs.updateOne({ videoFileId: failed }, { $set: { status: "failed", result: null } });
    const { body } = await list(p);
    expect(body.recordings.map((item: { count: string }) => item.count).sort()).toEqual(["done", "failed"]);
    expect(body.problems).toEqual([
      expect.objectContaining({ kind: "failed", cameraId: back.toHexString(), count: 1 }),
      expect.objectContaining({ kind: "gaps", cameraId: back.toHexString(), seconds: 7200 }),
    ]);
    // A later run that worked settles it, and so does one that is still going.
    await jobs.insertOne({
      ...(await jobs.findOne({ videoFileId: failed }))!, _id: new ObjectId(), status: "running", pipelineVersion: "door-camera-v5", createdAt: at("20:00"),
    });
    expect((await list(p)).body.problems.map((item: { kind: string }) => item.kind)).toEqual(["gaps"]);
  });

  it("keeps footage inside the organization, and from people who may not see cameras", async () => {
    const p = await property();
    const other = await property();
    const id = await p.counted(await p.door(), at("09:00"), at("09:10"), []);
    expect((await list(p, { cookie: other.cookie })).status).toBe(403);
    expect((await list(p, { cookie: "" })).status).toBe(401);
    expect((await open(p, id, 0, other.cookie)).status).toBe(403);
    // Their own organization, someone else's recording.
    const stolen = await previewRecording(jsonRequest(`${other.base}/preview/${id}`, other.cookie, "GET"), other.orgId, id.toHexString());
    expect(stolen.status).toBe(404);
    const media = await previewMedia(jsonRequest(`${other.base}/preview/${id}/media`, other.cookie, "GET"), other.orgId, id.toHexString());
    expect(media.status).toBe(404);

    const role = await p.db.collection("roles").findOne({ name: "team_member" });
    await p.db.collection("memberships").updateMany({ organizationId: p.organizationId }, { $set: { roleId: role!._id } });
    expect((await p.read()).status).toBe(200);
    expect((await list(p)).status).toBe(403);
    expect((await open(p, id)).status).toBe(403);
  });

  it("lists the recordings of one recording's day, for its own page", async () => {
    const p = await property();
    const door = await p.door();
    const [first, second] = [await p.counted(door, at("08:00"), at("09:00"), []), await p.counted(door, at("10:00"), at("11:00"), [["10:30", "exit"]])];
    await p.counted(door, at("08:00", "2026-10-11"), at("09:00", "2026-10-11"), []);
    await p.db.collection(VideoCollections.files).updateOne({ _id: second }, { $set: { originalName: "door.mp4" } });
    const day = (id: ObjectId, cookie = p.cookie) => previewList(jsonRequest(`${p.base}/preview?videoId=${id}`, cookie, "GET"), p.orgId);
    const body = await (await day(second)).json();
    expect(body.recordings.map((item: { id: string }) => item.id)).toEqual([first, second].map(String));
    expect(body.recordings[1]).toMatchObject({ name: "door.mp4", exits: 1 });
    expect((await day(new ObjectId())).status).toBe(404);
  });
});
