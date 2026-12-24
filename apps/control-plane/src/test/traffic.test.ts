import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { sweepRetention } from "@/lib/features/video-processing/retention/sweep";
import { queryReport } from "@/lib/features/reporting-assistant/web";
import { openRanges } from "@/lib/features/reporting-assistant/time";
import { traffic } from "@/lib/modules/premises/analytics";
import { refreshDaily } from "@/lib/modules/premises/daily";
import { PremisesCollections } from "@/lib/modules/premises/documents";
import { listVideos } from "@/lib/modules/premises/videos";
import { freshOrg, jsonRequest } from "@/test/helpers";

const DAY = "2026-10-10";
const at = (clock: string, day = DAY) => new Date(`${day}T${clock}:00Z`);

type Passage = [clock: string, direction: "entry" | "exit"];

async function property(hours: { start: string; end: string } | null = { start: "08:00", end: "18:00" }) {
  const org = await freshOrg("Traffic");
  const db = await getMongoDb();
  const scope = { organizationId: new ObjectId(org.orgId), locationId: new ObjectId() };
  await db.collection(PremisesCollections.locations).insertOne({
    _id: scope.locationId, organizationId: scope.organizationId, name: "Warehouse", status: "active", timezone: "UTC",
    configuration: { operatingHours: hours },
  });

  async function door(role = "combined") {
    const _id = new ObjectId();
    await db.collection(PremisesCollections.cameras).insertOne({ ...scope, _id, name: `Door ${_id}`, role, status: "active", retentionDays: null });
    return _id;
  }

  /** One recording that finished the default door count. */
  async function counted(cameraId: ObjectId, from: Date, until: Date, passages: Passage[], day = DAY) {
    const videoFileId = new ObjectId();
    const processingJobId = new ObjectId();
    const entries = passages.filter(([, direction]) => direction === "entry").length;
    await db.collection(VideoCollections.files).insertOne({
      ...scope, _id: videoFileId, cameraId, checksumSha256: videoFileId.toHexString(), sourceStart: from, sourceEnd: until,
      byteSize: 1, storageKey: "/nonexistent/clip.mp4", status: "ready", createdAt: from,
    });
    await db.collection(VideoCollections.jobs).insertOne({
      ...scope, _id: processingJobId, videoFileId, cameraId, kind: "direction-count", status: "completed", createdAt: from,
      pipelineVersion: "door-camera-v4", segmentIndex: -1,
      result: { crossingCount: passages.length, enteredCount: entries, leftCount: passages.length - entries },
    });
    if (passages.length) await db.collection(VideoCollections.crossings).insertMany(passages.map(([clock, direction], index) => ({
      ...scope, cameraId, videoFileId, processingJobId, trackKey: `t${index}`, direction, sourceTimestamp: at(clock, day),
    })));
    return videoFileId;
  }

  const base = `http://localhost/api/orgs/${org.orgId}`;
  const read = async (period = DAY, location = scope.locationId) => {
    const query = new URLSearchParams({ locationId: location.toHexString(), period });
    const response = await traffic(jsonRequest(`${base}/analytics/traffic?${query}`, org.cookie, "GET"), org.orgId);
    return { status: response.status, body: await response.json() };
  };
  const report = async (day = DAY) => (await queryReport(jsonRequest(`${base}/reporting/query`, org.cookie, "POST", {
    metric: "movement", locationId: scope.locationId.toHexString(), from: `${day}T00:00:00Z`,
    until: new Date(at("00:00", day).getTime() + 86_400_000).toISOString(),
  }), org.orgId)).json();
  return { ...org, ...scope, db, base, door, counted, read, report };
}

const workday: Passage[] = [["09:00", "entry"], ["09:30", "entry"], ["10:00", "exit"], ["12:00", "entry"], ["13:30", "exit"], ["14:00", "exit"]];

describe("traffic", () => {
  it("gives the dashboard, the daily report and the chat the same numbers", async () => {
    const p = await property();
    await p.counted(await p.door(), at("08:00"), at("18:00"), workday);
    const { body } = await p.read();
    expect(body).toMatchObject({ entries: 3, exits: 3, coverage: "complete", unit: "hour", timezone: "UTC" });
    expect(await p.report()).toMatchObject({ counts: { entries: 3, exits: 3 }, coverage: "complete" });
    expect(await refreshDaily(p.db, p.organizationId, at("09:00", "2026-10-11")))
      .toMatchObject([{ counts: { entries: 3, exits: 3 }, coverage: "complete" }]);
  });

  it("puts each passage in its hour and marks hours without footage", async () => {
    const p = await property();
    await p.counted(await p.door(), at("08:00"), at("12:00"), workday.slice(0, 3));
    const { body } = await p.read();
    expect(body.coverage).toBe("partial");
    expect(body.series).toHaveLength(24);
    expect(body.series[9]).toEqual({ start: at("09:00").toISOString(), entries: 2, exits: 0, missing: false });
    expect(body.series[13]).toMatchObject({ entries: 0, missing: true });
    // Closed, so no footage is expected.
    expect(body.series[20]).toMatchObject({ missing: false });
  });

  it("reports only the period asked for", async () => {
    const p = await property();
    const door = await p.door();
    await p.counted(door, at("08:00"), at("18:00"), workday);
    await p.counted(door, at("08:00", "2026-10-11"), at("18:00", "2026-10-11"), [["09:00", "entry"]], "2026-10-11");
    expect((await p.read("2026-10-11")).body).toMatchObject({ entries: 1, exits: 0 });
    const both = (await p.read("from 2026-10-10 to 2026-10-12")).body;
    expect(both).toMatchObject({ entries: 4, exits: 3, unit: "day" });
    expect(both.series.map((row: { entries: number }) => row.entries)).toEqual([3, 1, 0]);
  });

  it("leaves unknown totals empty instead of zero", async () => {
    const p = await property();
    await p.door();
    expect((await p.read()).body).toMatchObject({
      entries: null, exits: null, coverage: "unavailable",
      inside: { count: null, reason: "no_footage" }, averageStay: { seconds: null, reason: "no_footage" },
    });
  });

  it("keeps counts when the footage expires, until the event limit removes them", async () => {
    const p = await property();
    await p.counted(await p.door(), at("08:00"), at("18:00"), workday);
    const retention = (videoDays: number | null, eventDays: number | null) => p.db.collection("organizations").updateOne(
      { _id: p.organizationId }, { $set: { "settings.retention": { videoDays, eventDays, faceImageDays: null, embeddingDays: null } } });
    await retention(5, null);
    await sweepRetention(p.db, at("09:00", "2026-10-20"));
    expect(await p.db.collection(VideoCollections.files).findOne({ organizationId: p.organizationId })).toMatchObject({ status: "deleted" });
    expect(await p.report()).toMatchObject({ counts: { entries: 3, exits: 3 }, coverage: "complete" });
    expect((await p.read()).body).toMatchObject({ entries: 3, exits: 3 });

    await retention(5, 5);
    await sweepRetention(p.db, at("09:00", "2026-10-20"));
    expect(await p.report()).toMatchObject({ counts: { entries: 0, exits: 0 }, coverage: "unavailable" });
    expect((await p.read()).body).toMatchObject({ entries: null, coverage: "unavailable" });
  });

  it("estimates people inside from opening time to the last counted footage", async () => {
    const p = await property();
    const door = await p.door();
    await p.counted(door, at("08:00"), at("13:00"), workday.slice(0, 4));
    expect((await p.read()).body.inside).toEqual({ count: 2, asOf: at("13:00").toISOString(), atLeast: false });
    // A second door with no footage means someone may have left unseen.
    await p.door("exit");
    expect((await p.read()).body.inside).toEqual({ count: null, reason: "gaps" });
  });

  it("counts staff who arrive before opening", async () => {
    const p = await property();
    await p.counted(await p.door(), at("07:00"), at("12:00"), [["07:45", "entry"], ["09:00", "entry"], ["09:30", "exit"]]);
    expect((await p.read()).body.inside).toMatchObject({ count: 1, atLeast: false });
  });

  it("does not guess who is inside when the night began before the period", async () => {
    const p = await property({ start: "18:00", end: "02:00" });
    await p.counted(await p.door(), at("00:00"), at("01:00"), [["00:30", "exit"]]);
    expect((await p.read()).body.inside).toEqual({ count: null, reason: "started_earlier" });
  });

  it("says at least when people were already inside", async () => {
    const p = await property(null);
    await p.counted(await p.door(), at("00:00"), new Date("2026-10-11T00:00:00Z"), [["07:00", "exit"], ["07:30", "exit"], ["09:00", "entry"]]);
    expect((await p.read()).body.inside).toMatchObject({ count: 1, atLeast: true });
  });

  it("estimates the average stay only for whole, covered and balanced days", async () => {
    const p = await property();
    const door = await p.door();
    await p.counted(door, at("08:00"), at("18:00"), workday);
    // Stays of 1 h, 4.5 h and 1.5 h, whichever exit belongs to whom: 7 hours over 3 entries.
    expect((await p.read()).body.averageStay).toEqual({ seconds: 8400, days: 1 });
    await p.counted(door, at("08:00", "2026-10-11"), at("18:00", "2026-10-11"), [["09:00", "entry"], ["10:00", "entry"], ["11:00", "exit"]], "2026-10-11");
    expect((await p.read("2026-10-11")).body.averageStay).toEqual({ seconds: null, reason: "unbalanced" });
    expect((await p.read("from 2026-10-10 to 2026-10-11")).body.averageStay).toEqual({ seconds: 8400, days: 1 });

    const hotel = await property(null);
    await hotel.counted(await hotel.door(), at("00:00"), new Date("2026-10-11T00:00:00Z"), workday);
    expect((await hotel.read()).body.averageStay).toEqual({ seconds: null, reason: "always_open" });
  });

  it("does not estimate from an older count that has no times", async () => {
    const p = await property();
    const file = await p.counted(await p.door(), at("08:00"), at("18:00"), []);
    await p.db.collection(VideoCollections.jobs).updateOne({ videoFileId: file }, { $set: { result: { enteredCount: 5, leftCount: 5 } } });
    expect((await p.read()).body).toMatchObject({ entries: 5, exits: 5, inside: { reason: "no_times" }, averageStay: { reason: "no_times" } });
  });

  it("refuses another organization's location and an unclear period", async () => {
    const p = await property();
    const other = await property();
    expect((await p.read(DAY, other.locationId)).status).toBe(404);
    expect((await p.read("whenever")).status).toBe(400);
    const outsider = await traffic(jsonRequest(`${p.base}/analytics/traffic?locationId=${p.locationId}&period=today`, other.cookie, "GET"), p.orgId);
    expect(outsider.status).toBe(403);
  });

  it("follows opening hours past midnight and across clock changes", () => {
    const range = (from: string, until: string, hours: { start: string; end: string }) =>
      openRanges(new Date(from), new Date(until), "America/New_York", hours).map(({ start, end }) => [start.toISOString(), end.toISOString()]);
    expect(range("2026-07-02T04:00:00Z", "2026-07-03T04:00:00Z", { start: "18:00", end: "02:00" })).toEqual([
      ["2026-07-01T22:00:00.000Z", "2026-07-02T06:00:00.000Z"], ["2026-07-02T22:00:00.000Z", "2026-07-03T06:00:00.000Z"],
    ]);
    // 02:30 does not exist on this day, so it opens when the clock reads 03:30.
    expect(range("2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z", { start: "02:30", end: "09:00" }))
      .toEqual([["2026-03-08T07:30:00.000Z", "2026-03-08T13:00:00.000Z"]]);
  });

  it("lists the newest recordings first when asked", async () => {
    const p = await property();
    const door = await p.door();
    const ids = [];
    for (const hour of ["08", "09", "10"]) ids.push((await p.counted(door, at(`${hour}:00`), at(`${hour}:30`), [])).toHexString());
    const page = async (query: string) => (await listVideos(jsonRequest(`${p.base}/videos?limit=2&order=newest${query}`, p.cookie, "GET"), p.orgId)).json();
    const first = await page("");
    expect(first.items.map((item: { id: string }) => item.id)).toEqual([ids[2], ids[1]]);
    expect((await page(`&cursor=${first.nextCursor}`)).items.map((item: { id: string }) => item.id)).toEqual([ids[0]]);
  });
});
