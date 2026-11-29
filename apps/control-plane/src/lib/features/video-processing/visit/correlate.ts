import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { PersonEventType } from "@/lib/features/video-processing/person-event/events";

export type VisitStatus = "open" | "closed" | "needs_review" | "incomplete" | "manually_corrected";

export type VisitEvent = {
  id: string;
  locationId: string;
  personId: string | null;
  linkKey?: string | null;
  eventType: PersonEventType;
  sourceTimestamp: Date;
  confidence: number;
};

export type VisitDraft = {
  locationId: string;
  personId: string | null;
  linkKey: string | null;
  entryEventId: string | null;
  exitEventId: string | null;
  entryTimestamp: Date | null;
  exitTimestamp: Date | null;
  durationSeconds: number | null;
  status: VisitStatus;
  confidence: number | null;
};

export type VisitDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  processingJobId: ObjectId;
  pipelineVersion: string;
  personId: ObjectId | null;
  entryEventId: ObjectId | null;
  exitEventId: ObjectId | null;
  entryTimestamp: Date | null;
  exitTimestamp: Date | null;
  durationSeconds: number | null;
  status: VisitStatus;
  confidence: number | null;
  createdAt: Date;
};

/** Visit Correlation. Match an entrance to an exit. Do not invent a missing time. */
export function correlateVisits(events: VisitEvent[], maxOpenSeconds: number): VisitDraft[] {
  const byLocation = new Map<string, VisitEvent[]>();
  for (const event of events) {
    const list = byLocation.get(event.locationId) ?? [];
    list.push(event);
    byLocation.set(event.locationId, list);
  }
  const drafts: VisitDraft[] = [];
  for (const [locationId, locationEvents] of byLocation) {
    drafts.push(...correlateLocation(locationId, locationEvents, maxOpenSeconds));
  }
  return drafts;
}

export async function insertVisits(db: Db, visits: VisitDoc[]): Promise<void> {
  if (visits.length === 0) return;
  await db.collection<VisitDoc>(VideoCollections.visits).insertMany(visits);
}

export async function listActiveVisits(db: Db, organizationId: ObjectId, locationId: ObjectId): Promise<VisitDoc[]> {
  const jobs = await db
    .collection<{ _id: ObjectId }>(VideoCollections.jobs)
    .find({ organizationId, locationId, active: true, status: "completed" })
    .toArray();
  const jobIds = jobs.map((job) => job._id);
  if (jobIds.length === 0) return [];
  return db
    .collection<VisitDoc>(VideoCollections.visits)
    .find({ organizationId, locationId, processingJobId: { $in: jobIds } })
    .sort({ entryTimestamp: 1 })
    .toArray();
}

function correlateLocation(locationId: string, events: VisitEvent[], maxOpenSeconds: number): VisitDraft[] {
  const ordered = [...events].sort((left, right) => {
    const delta = left.sourceTimestamp.getTime() - right.sourceTimestamp.getTime();
    if (delta !== 0) return delta;
    if (left.eventType === right.eventType) return 0;
    return left.eventType === "entered" ? -1 : 1;
  });
  const open: VisitDraft[] = [];
  const done: VisitDraft[] = [];
  for (const event of ordered) {
    if (event.eventType === "entered") {
      open.push({
        locationId,
        personId: event.personId,
        linkKey: event.linkKey ?? null,
        entryEventId: event.id,
        exitEventId: null,
        entryTimestamp: event.sourceTimestamp,
        exitTimestamp: null,
        durationSeconds: null,
        status: "open",
        confidence: event.confidence,
      });
      continue;
    }
    const candidates = open.filter((visit) => {
      if (visit.status !== "open" || !visit.entryTimestamp) return false;
      if (!personCompatible(visit, event)) return false;
      const gapSeconds = (event.sourceTimestamp.getTime() - visit.entryTimestamp.getTime()) / 1000;
      return gapSeconds >= 0 && gapSeconds <= maxOpenSeconds;
    });
    if (candidates.length === 1) {
      const visit = candidates[0];
      if (!visit?.entryTimestamp) continue;
      visit.exitEventId = event.id;
      visit.exitTimestamp = event.sourceTimestamp;
      visit.durationSeconds = (event.sourceTimestamp.getTime() - visit.entryTimestamp.getTime()) / 1000;
      visit.status = "closed";
      visit.confidence = Math.min(visit.confidence ?? event.confidence, event.confidence);
      if (visit.personId === null) visit.personId = event.personId;
      open.splice(open.indexOf(visit), 1);
      done.push(visit);
      continue;
    }
    if (candidates.length > 1) {
      for (const visit of candidates) visit.status = "needs_review";
    }
    done.push({
      locationId,
      personId: event.personId,
      linkKey: event.linkKey ?? null,
      entryEventId: null,
      exitEventId: event.id,
      entryTimestamp: null,
      exitTimestamp: event.sourceTimestamp,
      durationSeconds: null,
      status: "incomplete",
      confidence: event.confidence,
    });
  }
  return [...done, ...open];
}

function personCompatible(
  visit: { personId: string | null; linkKey: string | null },
  event: VisitEvent,
): boolean {
  if (visit.personId && event.personId) return visit.personId === event.personId;
  if (visit.linkKey && event.linkKey) return visit.linkKey === event.linkKey;
  return false;
}
