import type { Db, Document, ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { JobKind, ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { alwaysOpen, openRanges, previousWindow, type Range } from "@/lib/features/reporting-assistant/time";
import { openGaps } from "./coverage";
import { PremisesCollections, type CameraDoc, type CameraRole, type LocationDoc } from "./documents";

// The one place that counts entries and exits. The dashboard, daily reports and reporting chat all read it.

type File = Pick<VideoFileDoc, "_id" | "cameraId" | "sourceStart"> & { sourceEnd: Date };
type Job = Pick<ProcessingJobDoc, "_id" | "videoFileId" | "kind" | "result">;
type Door = Pick<CameraDoc, "_id" | "locationId">;
type Scope = { organizationId: ObjectId; locationId?: ObjectId; cameraId?: ObjectId };
type Totals = { entries: number; exits: number };

export type Coverage = "complete" | "partial" | "unavailable";
export type Footage = { scope: Scope; from: Date; until: Date; files: File[]; doors: Door[]; locations: LocationDoc[]; jobs: Job[]; superseded: ObjectId[] };
export type Unknown = "no_footage" | "gaps" | "no_times" | "always_open" | "not_finished" | "unbalanced" | "no_visits" | "started_earlier" | "one_door";

export const DOOR_ROLES: CameraRole[] = ["entrance", "exit", "combined"];
const LIMIT = { maxTimeMS: 5000 };
const HOUR = 3_600_000;
/** Entries and exits further apart than this mean people were missed, so a stay cannot be estimated. */
const BALANCE = 0.1;

/** The recordings of a window with the newest finished run of each kind. */
export async function findFootage(
  db: Db, organizationId: ObjectId,
  { locationId, cameraId, from, until }: { locationId: ObjectId | null; cameraId?: ObjectId | null; from: Date; until: Date },
  roles: CameraRole[], kinds: JobKind[],
): Promise<Footage> {
  const place = { organizationId, ...(locationId ? { locationId } : {}) };
  const scope: Scope = { ...place, ...(cameraId ? { cameraId } : {}) };
  const [files, doors, locations] = await Promise.all([
    // Retention marks footage as deleted and keeps its counts. A person's own delete removes the runs too.
    db.collection<File>(VideoCollections.files).find({
      ...scope, status: { $in: ["ready", "deleted", null] },
      sourceStart: { $lt: until }, sourceEnd: { $gt: from },
    }, { projection: { cameraId: 1, sourceStart: 1, sourceEnd: 1 }, ...LIMIT }).toArray(),
    db.collection<Door>(PremisesCollections.cameras)
      .find({ ...place, ...(cameraId ? { _id: cameraId } : {}), status: "active", role: { $in: roles } }, { projection: { locationId: 1 }, ...LIMIT }).toArray(),
    db.collection<LocationDoc>(PremisesCollections.locations)
      .find({ organizationId, ...(locationId ? { _id: locationId } : {}) }, LIMIT).toArray(),
  ]);
  const found = files.length ? await db.collection<Job>(VideoCollections.jobs).find({
    organizationId, videoFileId: { $in: files.map((file) => file._id) }, status: "completed", kind: { $in: kinds },
  }, { projection: { videoFileId: 1, kind: 1, result: 1 }, ...LIMIT }).sort({ createdAt: -1, _id: -1 }).toArray() : [];
  const latest = new Map<string, Job>();
  const superseded: ObjectId[] = [];
  for (const job of found) {
    const key = `${job.videoFileId}:${job.kind}`;
    if (latest.has(key)) superseded.push(job._id);
    else latest.set(key, job);
  }
  return { scope, from, until, files, doors, locations, jobs: [...latest.values()], superseded };
}

/** How much of the opening hours the processed recordings cover, and up to when every door is known. */
export function coverageOf({ from, until, files, doors, locations }: Footage, processed: Set<string>, observed: boolean) {
  const byDoor = new Map<string, Range[]>();
  for (const file of files) {
    if (!processed.has(file._id.toHexString())) continue;
    const key = file.cameraId.toHexString();
    byDoor.set(key, [...(byDoor.get(key) ?? []), { start: file.sourceStart, end: file.sourceEnd }]);
  }
  const gaps = doors.flatMap((door) => {
    const location = locations.find((item) => item._id.equals(door.locationId));
    return openGaps(from, until, byDoor.get(door._id.toHexString()) ?? [], location?.timezone ?? "UTC", location?.configuration?.operatingHours);
  });
  const ends = doors.map((door) => Math.max(0, ...(byDoor.get(door._id.toHexString()) ?? []).map((range) => range.end.getTime())));
  const known = ends.length ? Math.min(...ends, until.getTime()) : 0;
  const state: Coverage = doors.length > 0 && byDoor.size > 0 && gaps.length === 0 ? "complete"
    : byDoor.size > 0 || observed ? "partial" : "unavailable";
  return { state, gaps, asOf: known > from.getTime() ? new Date(known) : null };
}

/**
 * Totals for a window. A recording counted by the door count uses its crossings, any other its events.
 * `untimed` is how many of the total came from old runs that saved no times.
 */
export async function countPassages(db: Db, footage: Footage) {
  const { scope, from, until, files, jobs, superseded } = footage;
  const doorCounts = new Map(jobs.filter((job) => job.kind === "direction-count").map((job) => [job.videoFileId.toHexString(), job]));
  const processed = new Set(jobs.map((job) => job.videoFileId.toHexString()).filter((id) => !doorCounts.has(id)));
  const chosen = [...doorCounts.values()];
  const inWindow = { $gte: from, $lt: until };
  const events: Document = {
    ...scope, sourceTimestamp: inWindow, eventType: { $in: ["entered", "exited"] },
    ...(superseded.length ? { processingJobId: { $nin: superseded } } : {}),
    ...(chosen.length ? { videoFileId: { $nin: chosen.map((job) => job.videoFileId) } } : {}),
  };
  const ofDoorCounts = {
    organizationId: scope.organizationId, processingJobId: { $in: chosen.map((job) => job._id) }, direction: { $in: ["entry", "exit"] },
  };
  const [eventRows, crossingRows] = await Promise.all([
    db.collection(VideoCollections.events).aggregate<{ _id: string; count: number }>([
      { $match: events }, { $group: { _id: "$eventType", count: { $sum: 1 } } },
    ], LIMIT).toArray(),
    chosen.length ? db.collection(VideoCollections.crossings).aggregate<Totals & { _id: ObjectId; total: number }>([
      { $match: { ...ofDoorCounts, sourceTimestamp: { $type: "date" } } },
      { $set: { inWindow: { $and: [{ $gte: ["$sourceTimestamp", from] }, { $lt: ["$sourceTimestamp", until] }] } } },
      { $group: {
        _id: "$processingJobId", total: { $sum: 1 },
        entries: { $sum: { $cond: [{ $and: ["$inWindow", { $eq: ["$direction", "entry"] }] }, 1, 0] } },
        exits: { $sum: { $cond: [{ $and: ["$inWindow", { $eq: ["$direction", "exit"] }] }, 1, 0] } },
      } },
    ], LIMIT).toArray() : [],
  ]);

  let entries = eventRows.find((row) => row._id === "entered")?.count ?? 0;
  let exits = eventRows.find((row) => row._id === "exited")?.count ?? 0;
  let untimed = 0;
  const byJob = new Map(crossingRows.map((row) => [row._id.toHexString(), row]));
  for (const file of files) {
    const id = file._id.toHexString();
    const job = doorCounts.get(id);
    if (!job) continue;
    const timed = byJob.get(job._id.toHexString());
    const { enteredCount, leftCount, crossingCount } = job.result ?? {};
    const whole = typeof enteredCount === "number" && typeof leftCount === "number" ? enteredCount + leftCount : null;
    if (whole !== null && (timed?.total ?? 0) === whole) {
      processed.add(id);
      entries += timed?.entries ?? 0;
      exits += timed?.exits ?? 0;
    } else if (whole !== null && crossingCount !== whole && file.sourceStart >= from && file.sourceEnd <= until) {
      // Older runs saved only whole-file totals. A run that did save times has since lost them to the event limit.
      processed.add(id);
      entries += enteredCount!;
      exits += leftCount!;
      untimed += whole;
    } else {
      entries += timed?.entries ?? 0;
      exits += timed?.exits ?? 0;
    }
  }
  return { entries, exits, untimed, processed, sources: [
    { name: VideoCollections.events, match: events },
    ...(chosen.length ? [{ name: VideoCollections.crossings, match: { ...ofDoorCounts, sourceTimestamp: inWindow } }] : []),
  ] };
}

type Counted = Awaited<ReturnType<typeof countPassages>>;
type Group = Totals & { entryMs: number; exitMs: number };

/** Groups the counted passages from `from` to `until` by an expression. The sums of times are measured from `from`. */
async function groupPassages(db: Db, { sources }: Counted, from: Date, until: Date, by: Document): Promise<Map<number, Group>> {
  const isEntry = { $in: [{ $ifNull: ["$direction", "$eventType"] }, ["entry", "entered"]] };
  const elapsed = { $subtract: ["$sourceTimestamp", from] };
  const groups = new Map<number, Group>();
  const found = await Promise.all(sources.map(({ name, match }) => db.collection(name).aggregate<Group & { _id: number | Date }>([
    { $match: match },
    { $match: { sourceTimestamp: { $gte: from, $lt: until } } },
    { $group: {
      _id: by,
      entries: { $sum: { $cond: [isEntry, 1, 0] } }, exits: { $sum: { $cond: [isEntry, 0, 1] } },
      entryMs: { $sum: { $cond: [isEntry, elapsed, 0] } }, exitMs: { $sum: { $cond: [isEntry, 0, elapsed] } },
    } },
  ], LIMIT).toArray()));
  for (const row of found.flat()) {
    const key = Number(row._id);
    const sum = groups.get(key) ?? { entries: 0, exits: 0, entryMs: 0, exitMs: 0 };
    groups.set(key, {
      entries: sum.entries + row.entries, exits: sum.exits + row.exits,
      entryMs: sum.entryMs + row.entryMs, exitMs: sum.exitMs + row.exitMs,
    });
  }
  return groups;
}

/** The index of the range each passage falls in. The ranges follow each other without gaps. */
const rangeIndex = (ranges: Range[]): Document => ({ $switch: {
  branches: ranges.map((range, index) => ({ case: { $lt: ["$sourceTimestamp", range.end] }, then: index })), default: ranges.length,
} });

const clip = (range: Range, from: Date, until: Date): Range => ({
  start: range.start < from ? from : range.start, end: range.end > until ? until : range.end,
});
const overlaps = (left: Range, right: Range) => left.start < right.end && right.start < left.end;

type Window = { from: Date; until: Date };

async function countWindow(db: Db, organizationId: ObjectId, location: LocationDoc, { from, until }: Window, cameraId: ObjectId | null) {
  const footage = await findFootage(db, organizationId, { locationId: location._id, cameraId, from, until }, DOOR_ROLES, ["direction-count", "consolidate"]);
  const counted = await countPassages(db, footage);
  return { counted, coverage: coverageOf(footage, counted.processed, counted.entries + counted.exits > 0) };
}

/** Totals to compare with. */
async function measurePrevious(db: Db, organizationId: ObjectId, location: LocationDoc, window: Window, cameraId: ObjectId | null, oneDoor: boolean) {
  const { counted, coverage } = await countWindow(db, organizationId, location, window, cameraId);
  const known = coverage.state !== "unavailable";
  return {
    ...window, coverage: coverage.state, entries: known ? counted.entries : null, exits: known ? counted.exits : null,
    averageStay: oneDoor ? { seconds: null, reason: "one_door" as const } : await estimateStay(db, location, counted, coverage, window.from, window.until),
  };
}

/** With a camera, only its own entries and exits count. People leave by other doors, so that says nothing about who is inside. */
export async function measureTraffic(db: Db, organizationId: ObjectId, location: LocationDoc, { from, until }: Window, cameraId: ObjectId | null = null) {
  const [{ counted, coverage }, doors] = await Promise.all([
    countWindow(db, organizationId, location, { from, until }, cameraId),
    cameraId ? db.collection<Door>(PremisesCollections.cameras)
      .countDocuments({ organizationId, locationId: location._id, status: "active", role: { $in: DOOR_ROLES } }, LIMIT) : 0,
  ]);
  const known = coverage.state !== "unavailable";
  const oneDoor = known && doors > 1;

  const days = openRanges(from, until, location.timezone, null).map((day) => clip(day, from, until));
  const unit = days.length <= 2 ? "hour" : "day";
  const steps = unit === "day" ? days : days.flatMap((day) => {
    const hours: Range[] = [];
    for (let start = day.start; start < day.end; start = new Date(start.getTime() + HOUR)) {
      hours.push(clip({ start, end: new Date(start.getTime() + HOUR) }, day.start, day.end));
    }
    return hours;
  });
  const [totals, inside, averageStay, previous] = await Promise.all([
    groupPassages(db, counted, from, until, rangeIndex(steps)),
    oneDoor ? { count: null, reason: "one_door" as const } : estimateInside(db, location, counted, coverage, from),
    oneDoor ? { seconds: null, reason: "one_door" as const } : estimateStay(db, location, counted, coverage, from, until),
    measurePrevious(db, organizationId, location, previousWindow({ from, until }, location.timezone), cameraId, oneDoor),
  ]);
  return {
    from, until, timezone: location.timezone, unit: unit as "hour" | "day",
    entries: known ? counted.entries : null,
    exits: known ? counted.exits : null,
    coverage: coverage.state,
    inside, averageStay, previous,
    series: steps.map((step, index) => ({
      start: step.start.toISOString(), entries: totals.get(index)?.entries ?? 0, exits: totals.get(index)?.exits ?? 0,
      missing: coverage.gaps.some((gap) => overlaps(gap, step)),
    })),
  };
}

type Known = ReturnType<typeof coverageOf>;

/** Someone may arrive before opening or leave after closing, so each passage belongs to the nearest open time. */
const halfClosed = (open: Range) => Math.max(0, 24 * HOUR - (open.end.getTime() - open.start.getTime())) / 2;

/**
 * Entries minus exits since opening, or since midnight for a place that never closes, up to when every door is known.
 * Someone who leaves before anyone entered was already there, so the count starts high enough never to go below zero.
 */
async function estimateInside(db: Db, location: LocationDoc, counted: Counted, { state, gaps, asOf }: Known, from: Date) {
  const unknown = (reason: Unknown) => ({ count: null, reason });
  if (state === "unavailable") return unknown("no_footage");
  if (!asOf) return unknown("gaps");
  if (counted.untimed) return unknown("no_times");
  const hours = location.configuration?.operatingHours;
  const session = openRanges(new Date(asOf.getTime() - 24 * HOUR), asOf, location.timezone, hours).at(-1);
  if (!session) return unknown("not_finished");
  if (session.start < from) return unknown("started_earlier");
  if (gaps.some((gap) => overlaps(gap, { start: session.start, end: asOf }))) return unknown("gaps");
  const early = alwaysOpen(hours) ? 0 : halfClosed(session);
  const minutes = await groupPassages(db, counted, new Date(Math.max(from.getTime(), session.start.getTime() - early)), asOf, { $dateTrunc: { date: "$sourceTimestamp", unit: "minute" } });
  let change = 0;
  let lowest = 0;
  for (const [, minute] of [...minutes].sort(([left], [right]) => left - right)) {
    change += minute.entries - minute.exits;
    lowest = Math.min(lowest, change);
  }
  return { count: change - lowest, asOf: asOf.toISOString(), atLeast: alwaysOpen(hours) || lowest < 0 };
}

/**
 * Nobody is followed from door to door, so this is an average for everyone and never one person's stay.
 * When a place starts and ends the day empty, the average stay is the average exit time minus the average
 * entry time. That needs opening hours, all the footage of the day, and about as many exits as entries.
 */
async function estimateStay(db: Db, location: LocationDoc, counted: Counted, { state, gaps }: Known, from: Date, until: Date) {
  const unknown = (reason: Unknown) => ({ seconds: null, reason });
  if (state === "unavailable") return unknown("no_footage");
  if (counted.untimed) return unknown("no_times");
  const hours = location.configuration?.operatingHours;
  if (alwaysOpen(hours)) return unknown("always_open");
  const finished = openRanges(from, until, location.timezone, hours).filter((day) => day.start >= from && day.end <= until);
  if (!finished.length) return unknown("not_finished");
  const around = finished.map((day, index) => {
    const next = finished[index + 1];
    return clip({
      start: new Date(day.start.getTime() - halfClosed(day)),
      end: new Date(next ? next.start.getTime() - halfClosed(next) : day.end.getTime() + halfClosed(day)),
    }, from, until);
  });
  const groups = await groupPassages(db, counted, around[0]!.start, around.at(-1)!.end, rangeIndex(around));
  const covered = finished.map((day, index) => ({ day, group: groups.get(index) }))
    .filter(({ day }) => !gaps.some((gap) => overlaps(gap, day)));
  if (!covered.length) return unknown("gaps");
  const visited = covered.flatMap(({ group }) => group ? [group] : []);
  if (!visited.length) return unknown("no_visits");
  let total = 0;
  let entries = 0;
  let days = 0;
  for (const day of visited) {
    if (!day.entries || !day.exits || Math.abs(day.entries - day.exits) > BALANCE * Math.max(day.entries, day.exits)) continue;
    const average = day.exitMs / day.exits - day.entryMs / day.entries;
    if (average <= 0) continue;
    total += average * day.entries;
    entries += day.entries;
    days += 1;
  }
  return days ? { seconds: Math.round(total / entries / 1000), days } : unknown("unbalanced");
}
