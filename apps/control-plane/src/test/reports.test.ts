import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it } from "vitest";
import { literalInput } from "@/lib/features/reporting-assistant/interpreter";
import { renderReport } from "@/lib/features/reporting-assistant/messages";
import { resetRateLimiter } from "@/lib/middleware/rate-limit";
import { updateOrganization } from "@/lib/modules/organization/service";
import { createLocation, updateLocation } from "@/lib/modules/premises/locations";
import { exportTraffic, trafficReport } from "@/lib/modules/premises/report";
import { wordsFor } from "@/lib/modules/premises/wording";
import { freshOrg, jsonRequest } from "@/test/helpers";
import { at, property, workday } from "@/test/property";

afterEach(resetRateLimiter);

describe("location type and capacity", () => {
  it("are saved, changed on their own, and checked", async () => {
    const org = await freshOrg("fleet");
    const base = `http://localhost/api/orgs/${org.orgId}/locations`;
    const create = (body: object) => createLocation(jsonRequest(base, org.cookie, "POST", { timezone: "UTC", ...body }), org.orgId);
    const plain = (await (await create({ name: "Lobby" })).json()).location;
    expect(plain).toMatchObject({ type: "other", configuration: { capacity: null } });
    const { location } = await (await create({ name: "Bus 7", type: "bus", capacity: 40, operatingHours: { start: "06:00", end: "22:00" } })).json();
    expect(location).toMatchObject({ type: "bus", configuration: { capacity: 40 } });

    const change = (body: object) => updateLocation(jsonRequest(`${base}/${location.id}`, org.cookie, "PATCH", body), org.orgId, location.id);
    expect((await (await change({ capacity: 55 })).json()).location)
      .toMatchObject({ type: "bus", configuration: { capacity: 55, operatingHours: { start: "06:00", end: "22:00" } } });
    expect((await (await change({ operatingHours: null })).json()).location.configuration).toMatchObject({ capacity: 55, operatingHours: null });
    expect((await (await change({ type: "office", capacity: null })).json()).location).toMatchObject({ type: "office", configuration: { capacity: null } });
    for (const bad of [{ type: "boat" }, { capacity: 0 }, { capacity: 1.5 }, { capacity: "40" }]) expect((await change(bad)).status).toBe(400);
  });

  it("choose the words", () => {
    expect(wordsFor("bus")).toMatchObject({ entered: "Boarded", exited: "Got off", inside: "On board" });
    expect(wordsFor("hotel")).toMatchObject({ entered: "Entered", exited: "Exited", inside: "People inside" });
    // Older locations have no type.
    expect(wordsFor(undefined)).toEqual(wordsFor("hotel"));

    const query = { metric: "movement" as const, locationId: null, from: at("00:00"), until: at("00:00", "2026-10-11") };
    const result = { counts: { entries: 1, exits: 2 }, coverage: "complete" as const };
    expect(renderReport({ query, scope: "Bus 7", timezone: "UTC", type: "bus" }, result)).toContain("Recorded 1 boarded and 2 got off at Bus 7");
    expect(renderReport({ query, scope: "Lobby", timezone: "UTC" }, result)).toContain("Recorded 1 entry and 2 exits at Lobby");
    expect(literalInput("How many people boarded and got off yesterday?").metric).toBe("movement");
    expect(literalInput("How many boarded yesterday?").metric).toBe("entries");
  });
});

it("changing one retention limit keeps the others", async () => {
  const org = await freshOrg("retention");
  const save = async (retention: object) => {
    const response = await updateOrganization(jsonRequest(`http://localhost/api/orgs/${org.orgId}`, org.cookie, "PATCH", { settings: { retention } }), org.orgId);
    return (await response.json()).organization.settings.retention;
  };
  await save({ videoDays: 30, faceImageDays: 7, embeddingDays: 14, eventDays: 90 });
  expect(await save({ videoDays: 10 })).toEqual({ videoDays: 10, faceImageDays: 7, embeddingDays: 14, eventDays: 90 });
  expect(await save({ videoDays: null })).toMatchObject({ videoDays: null, eventDays: 90 });
});

describe("reports", () => {
  /** A hotel with a full day and part of the next, and a bus nobody uploaded for. */
  async function two() {
    const p = await property();
    const door = await p.door();
    await p.counted(door, at("08:00"), at("18:00"), workday);
    await p.counted(door, at("08:00", "2026-10-11"), at("12:00", "2026-10-11"), [["09:00", "entry"]], "2026-10-11");
    const bus = new ObjectId();
    await p.db.collection("locations").updateOne({ _id: p.locationId }, { $set: { name: '=Ware, "house"', type: "warehouse" } });
    await p.db.collection("locations").insertMany([
      { _id: bus, organizationId: p.organizationId, name: "Bus 7", type: "bus", status: "active", timezone: "UTC", configuration: { operatingHours: null, capacity: 40 } },
      { _id: new ObjectId(), organizationId: p.organizationId, name: "Closed", status: "inactive", timezone: "UTC", configuration: { operatingHours: null } },
    ]);
    const ask = (route: typeof trafficReport, query: string, cookie = p.cookie) => route(jsonRequest(`${p.base}/analytics/report?${query}`, cookie, "GET"), p.orgId);
    return { ...p, bus, ask };
  }

  it("compare every active location with the period before", async () => {
    const p = await two();
    const { items } = await (await p.ask(trafficReport, "period=2026-10-11")).json();
    expect(items.map((item: { name: string }) => item.name)).toEqual(['=Ware, "house"', "Bus 7"]);
    expect(items[0]).toMatchObject({ type: "warehouse", entries: 1, exits: 0, coverage: "partial", previous: { entries: 3, exits: 3, coverage: "complete" } });
    expect(items[1]).toMatchObject({ type: "bus", capacity: 40, entries: null, coverage: "unavailable" });

    const one = await (await p.ask(trafficReport, `period=2026-10-10&locationId=${p.bus}`)).json();
    expect(one.items).toHaveLength(1);
    const outsider = await freshOrg("reports-outsider");
    expect((await p.ask(trafficReport, "period=2026-10-10", outsider.cookie)).status).toBe(403);
    expect((await p.ask(exportTraffic, "period=2026-10-10", outsider.cookie)).status).toBe(403);
    expect((await p.ask(trafficReport, `period=2026-10-10&locationId=${new ObjectId()}`)).status).toBe(404);
    expect((await p.ask(trafficReport, "period=soon")).status).toBe(400);
  });

  it("export the days as CSV, with unknown numbers left empty", async () => {
    const p = await two();
    const response = await p.ask(exportTraffic, "period=from 2026-10-10 to 2026-10-12");
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="visitspan-2026-10-10-to-2026-10-12.csv"');
    const lines = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer()).split("\r\n");
    // The first mark tells Excel the text is UTF-8. A name cannot start a formula.
    expect(lines).toEqual([
      "\ufeffLocation,Type,Date,Hour,Entered,Exited,Footage",
      `"'=Ware, ""house""",Warehouse,2026-10-10,,3,3,Complete`,
      `"'=Ware, ""house""",Warehouse,2026-10-11,,1,0,Some missing`,
      `"'=Ware, ""house""",Warehouse,2026-10-12,,,,Missing`,
      "Bus 7,Bus,2026-10-10,,,,Missing",
      "Bus 7,Bus,2026-10-11,,,,Missing",
      "Bus 7,Bus,2026-10-12,,,,Missing",
      "",
    ]);
  });

  it("export one day by hour, and keep older counts that have no times", async () => {
    const p = await two();
    const text = await (await p.ask(exportTraffic, `period=2026-10-10&locationId=${p.locationId}`)).text();
    expect(text).toContain(",2026-10-10,09:00,2,0,Complete\r\n");
    expect(text.trim().split("\r\n")).toHaveLength(25);

    await p.db.collection("crossings").deleteMany({ organizationId: p.organizationId });
    await p.db.collection("processingJobs").updateMany({ organizationId: p.organizationId }, { $unset: { "result.crossingCount": "" } });
    const older = await (await p.ask(exportTraffic, `period=from 2026-10-10 to 2026-10-12&locationId=${p.locationId}`)).text();
    expect(older).toContain(",Warehouse,Time unknown,,4,3,\r\n");
  });
});
