import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { reportingWindow } from "@/lib/features/reporting-assistant/time";
import { runTenant, withRequest } from "@/lib/middleware/tenant";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { PremisesCollections, type LocationDoc, type PersonCategoryDoc, type PersonDoc } from "@/lib/modules/premises/documents";
import { buildCoverage } from "@/lib/modules/premises/coverage";
import { measureTraffic } from "@/lib/modules/premises/traffic";
import { eventFilter } from "@/lib/modules/premises/events";
import { optionalQueryDate, optionalQueryId, withinHours } from "@/lib/modules/premises/shared";

type EventRow = { eventType: "entered" | "exited"; sourceTimestamp: Date; cameraId: ObjectId; personId: ObjectId | null };
type VisitRow = {
  locationId: ObjectId;
  personId: ObjectId | null;
  status: string;
  durationSeconds: number | null;
  entryTimestamp: Date | null;
};

/** One location's traffic for a period in its own time zone: "today", "last 7 days", "from 2026-10-01 to 2026-10-07". */
export function traffic(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "analytics.view", async (tenant) => {
      const url = new URL(request.url);
      const locationId = optionalQueryId(url, "locationId");
      if (!locationId) throw new HttpError(400, "locationId is required", "VALIDATION_ERROR");
      const location = await tenant.db.collection<LocationDoc>(PremisesCollections.locations)
        .findOne({ _id: locationId, organizationId: tenant.orgId });
      if (!location) throw new HttpError(404, "Location not found", "LOCATION_NOT_FOUND");
      const window = reportingWindow(url.searchParams.get("period") ?? "today", location.timezone, new Date());
      if (!window) throw new HttpError(400, "Use a day or a range of up to one year", "INVALID_PERIOD");
      const cameraId = optionalQueryId(url, "cameraId");
      if (cameraId && !await tenant.db.collection(PremisesCollections.cameras).findOne({ _id: cameraId, organizationId: tenant.orgId, locationId })) {
        throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      }
      const response = json({ locationId: locationId.toHexString(), ...await measureTraffic(tenant.db, tenant.orgId, location, window, cameraId) });
      response.headers.set("cache-control", "private, no-store");
      return response;
    }),
  );
}

export function occupancy(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "analytics.view", async (tenant) => {
      const url = new URL(request.url);
      const window = timeWindow(url);
      const locationId = optionalQueryId(url, "locationId");
      const visitFilter: Record<string, unknown> = { organizationId: tenant.orgId };
      if (locationId) visitFilter.locationId = locationId;
      const visits = await tenant.db
        .collection<VisitRow>(VideoCollections.visits)
        .find(visitFilter, { projection: { locationId: 1, personId: 1, status: 1, durationSeconds: 1, entryTimestamp: 1 } })
        .limit(5000)
        .toArray();
      const open = visits.filter((visit) => visit.status === "open");
      const people = await loadPeople(tenant.db, tenant.orgId, open.map((visit) => visit.personId));
      const categories = await tenant.db
        .collection<PersonCategoryDoc>(PremisesCollections.categories)
        .find({ organizationId: tenant.orgId })
        .toArray();
      const categoryById = new Map(categories.map((category) => [category._id.toHexString(), category]));
      const classification = { staff: 0, visitor: 0, other: 0, unknown: 0 };
      const byCategory = new Map<string, number>();
      let identified = 0;
      for (const visit of open) {
        if (!visit.personId) {
          classification.unknown += 1;
          continue;
        }
        const person = people.get(visit.personId.toHexString());
        if (!person) {
          classification.unknown += 1;
          continue;
        }
        identified += 1;
        const category = person.categoryId ? categoryById.get(person.categoryId.toHexString()) : undefined;
        const name = category?.name ?? "Uncategorized";
        byCategory.set(name, (byCategory.get(name) ?? 0) + 1);
        const kind = category?.kind;
        if (kind === "staff" || kind === "employee") classification.staff += 1;
        else if (kind === "visitor" || kind === "guest" || kind === "customer") classification.visitor += 1;
        else classification.other += 1;
      }
      const events = await loadEvents(tenant.db, tenant.orgId, url);
      const locations = await tenant.db
        .collection<LocationDoc>(PremisesCollections.locations)
        .find({ organizationId: tenant.orgId })
        .limit(200)
        .toArray();
      const observedByLocation = new Map<string, { observed: number; identified: number }>();
      for (const visit of open) {
        const key = visit.locationId.toHexString();
        const row = observedByLocation.get(key) ?? { observed: 0, identified: 0 };
        row.observed += 1;
        if (visit.personId && people.has(visit.personId.toHexString())) row.identified += 1;
        observedByLocation.set(key, row);
      }
      const durations = visits
        .filter((visit) => (visit.status === "closed" || visit.status === "manually_corrected") && typeof visit.durationSeconds === "number")
        .map((visit) => visit.durationSeconds as number);
      const coverageReport = await buildCoverage(tenant.db, tenant.orgId, window);
      const [locationCount, cameraCount, peopleCount] = await Promise.all([
        tenant.db.collection(PremisesCollections.locations).countDocuments({ organizationId: tenant.orgId, status: "active" }),
        tenant.db.collection(PremisesCollections.cameras).countDocuments({ organizationId: tenant.orgId, status: "active" }),
        tenant.db.collection(PremisesCollections.people).countDocuments({ organizationId: tenant.orgId, status: { $ne: "deleted" } }),
      ]);
      return json({
        observed: open.length,
        identified,
        unknown: open.length - identified,
        entries: events.rows.filter((event) => event.eventType === "entered").length,
        exits: events.rows.filter((event) => event.eventType === "exited").length,
        incomplete: visits.filter((visit) => visit.status === "incomplete").length,
        needsReview: visits.filter((visit) => visit.status === "needs_review").length,
        averageDurationSeconds: average(durations),
        peakOccupancy: peak(events.rows),
        truncated: events.truncated,
        from: window.from,
        to: window.to,
        byClassification: classification,
        byCategory: [...byCategory.entries()].map(([category, count]) => ({ category, count })),
        byLocation: locations.map((location) => {
          const counts = observedByLocation.get(location._id.toHexString()) ?? { observed: 0, identified: 0 };
          const hours = location.configuration.operatingHours;
          return {
            locationId: location._id.toHexString(),
            name: location.name,
            observed: counts.observed,
            identified: counts.identified,
            withinOperatingHours: hours ? withinHours(new Date(), location.timezone, hours.start, hours.end) : null,
          };
        }),
        byCamera: cameraCounts(events.rows),
        usage: { locations: locationCount, activeCameras: cameraCount, people: peopleCount },
        coverageComplete: coverageReport.complete,
      });
    }),
  );
}

export function entryCounts(request: Request, orgId: string): Promise<Response> {
  return movement(request, orgId, "entered");
}

export function exitCounts(request: Request, orgId: string): Promise<Response> {
  return movement(request, orgId, "exited");
}

export function visitDuration(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "analytics.view", async (tenant) => {
      const url = new URL(request.url);
      const window = timeWindow(url);
      const locationId = optionalQueryId(url, "locationId");
      const threshold = thresholdSeconds(url);
      const filter: Record<string, unknown> = {
        organizationId: tenant.orgId,
        status: { $in: ["closed", "manually_corrected"] },
        durationSeconds: { $type: "number" },
      };
      if (locationId) filter.locationId = locationId;
      if (window.from || window.to) {
        const range: Record<string, Date> = {};
        if (window.from) range.$gte = window.from;
        if (window.to) range.$lte = window.to;
        filter.exitTimestamp = range;
      }
      const rows = await tenant.db
        .collection<{ durationSeconds: number }>(VideoCollections.visits)
        .find(filter, { projection: { durationSeconds: 1 } })
        .limit(5000)
        .toArray();
      const durations = rows.map((row) => row.durationSeconds);
      return json({
        averageSeconds: average(durations),
        medianSeconds: median(durations),
        longVisitCount: durations.filter((seconds) => seconds >= threshold).length,
        sampleCount: durations.length,
        thresholdSeconds: threshold,
        from: window.from?.toISOString() ?? null,
        to: window.to?.toISOString() ?? null,
      });
    }),
  );
}

function movement(request: Request, orgId: string, eventType: "entered" | "exited"): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "analytics.view", async (tenant) => {
      const url = new URL(request.url);
      const window = timeWindow(url);
      const events = await loadEvents(tenant.db, tenant.orgId, url, eventType);
      return json({
        count: events.rows.length,
        truncated: events.truncated,
        from: window.from?.toISOString() ?? null,
        to: window.to?.toISOString() ?? null,
        byCamera: cameraCounts(events.rows),
      });
    }),
  );
}

async function loadEvents(
  db: Db,
  organizationId: ObjectId,
  url: URL,
  eventType?: "entered" | "exited",
): Promise<{ rows: EventRow[]; truncated: boolean }> {
  const rows = await db
    .collection<EventRow>(VideoCollections.events)
    .find(eventFilter(organizationId, url, eventType), { projection: { eventType: 1, sourceTimestamp: 1, cameraId: 1, personId: 1 } })
    .sort({ sourceTimestamp: 1, _id: 1 })
    .limit(5001)
    .toArray();
  return { rows: rows.slice(0, 5000), truncated: rows.length > 5000 };
}

async function loadPeople(db: Db, organizationId: ObjectId, ids: Array<ObjectId | null>): Promise<Map<string, PersonDoc>> {
  const unique = [...new Map(ids.filter((id): id is ObjectId => id !== null).map((id) => [id.toHexString(), id])).values()];
  if (unique.length === 0) return new Map();
  const people = await db
    .collection<PersonDoc>(PremisesCollections.people)
    .find({ organizationId, _id: { $in: unique } })
    .toArray();
  return new Map(people.map((person) => [person._id.toHexString(), person]));
}

function timeWindow(url: URL): { from: Date | null; to: Date | null } {
  return { from: optionalQueryDate(url, "from"), to: optionalQueryDate(url, "to") };
}

function thresholdSeconds(url: URL): number {
  const raw = url.searchParams.get("thresholdSeconds");
  if (!raw) return 8 * 60 * 60;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 8 * 60 * 60;
  return parsed;
}

function cameraCounts(rows: EventRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = row.cameraId.toHexString();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([cameraId, count]) => ({ cameraId, count }));
}

function peak(rows: EventRow[]): number {
  let current = 0;
  let highest = 0;
  for (const row of rows) {
    if (row.eventType === "entered") current += 1;
    else if (row.eventType === "exited") current = Math.max(0, current - 1);
    if (current > highest) highest = current;
  }
  return highest;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    const left = sorted[mid - 1];
    const right = sorted[mid];
    if (left === undefined || right === undefined) return null;
    return (left + right) / 2;
  }
  return sorted[mid] ?? null;
}
