import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { auditMutation, runTenant, type TenantContext, withRequest } from "@/lib/middleware/tenant";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { VisitStatus } from "@/lib/features/video-processing/visit/correlate";
import { publicVisit, type CorrectionRecord, type StoredEvent, type StoredVisit } from "@/lib/modules/premises/documents";
import { findPerson } from "@/lib/modules/premises/people";
import { boundedString, jsonBody, optionalQueryId } from "@/lib/modules/premises/shared";
import { pageArgs, requireObjectId } from "@/lib/validate";

const STATUSES: readonly VisitStatus[] = ["open", "closed", "needs_review", "incomplete", "manually_corrected"];

export function listVisits(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "visit.view", async (tenant) => {
      const url = new URL(request.url);
      const { limit, cursor } = pageArgs(url);
      const filter: Record<string, unknown> = { organizationId: tenant.orgId };
      const locationId = optionalQueryId(url, "locationId");
      const personId = optionalQueryId(url, "personId");
      if (locationId) filter.locationId = locationId;
      if (personId) filter.personId = personId;
      if (url.searchParams.get("unmatched") === "true") filter.personId = null;
      const status = url.searchParams.get("status");
      if (status) {
        if (!STATUSES.includes(status as VisitStatus)) throw new HttpError(400, "status is invalid", "VALIDATION_ERROR");
        filter.status = status;
      }
      if (cursor) filter._id = { $gt: cursor };
      const items = await tenant.db
        .collection<StoredVisit>(VideoCollections.visits)
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: items.map(publicVisit),
        nextCursor: items.length === limit ? items[items.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export function getVisit(request: Request, orgId: string, visitId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "visit.view", async (tenant) => {
      const visit = await findVisit(tenant.db, tenant.orgId, requireObjectId(visitId, "INVALID_VISIT_ID"));
      if (!visit) throw new HttpError(404, "Visit not found", "VISIT_NOT_FOUND");
      return json({ visit: publicVisit(visit) });
    }),
  );
}

export function closeVisit(request: Request, orgId: string, visitId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "visit.manage", async (tenant) => {
      const id = requireObjectId(visitId, "INVALID_VISIT_ID");
      const before = await findVisit(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Visit not found", "VISIT_NOT_FOUND");
      const body = await jsonBody(request);
      if (typeof body.exitEventId !== "string") throw new HttpError(400, "exitEventId is required", "VALIDATION_ERROR");
      const exit = await loadExit(tenant.db, tenant.orgId, before, body.exitEventId);
      if (before.exitEventId?.equals(exit._id) && before.status === "closed" && before.durationSeconds !== null) {
        return json({ visit: publicVisit(before) });
      }
      const entryTimestamp = before.entryTimestamp;
      if (!entryTimestamp) throw new HttpError(400, "Visit has no entry timestamp", "INVALID_VISIT");
      const durationSeconds = durationBetween(entryTimestamp, exit.sourceTimestamp);
      const after = await saveVisit(tenant, before, {
        ...before,
        exitEventId: exit._id,
        exitTimestamp: exit.sourceTimestamp,
        durationSeconds,
        status: "closed",
      }, noteFrom(body.note));
      return json({ visit: publicVisit(after) });
    }),
  );
}

export function correctVisit(request: Request, orgId: string, visitId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "visit.manage", async (tenant) => {
      const id = requireObjectId(visitId, "INVALID_VISIT_ID");
      const before = await findVisit(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Visit not found", "VISIT_NOT_FOUND");
      const body = await jsonBody(request);
      const next: StoredVisit = { ...before };
      if ("personId" in body) next.personId = await resolvePerson(tenant.db, tenant.orgId, body.personId);
      if ("entryEventId" in body) {
        if (body.entryEventId === null) {
          next.entryEventId = null;
          next.entryTimestamp = null;
        } else if (typeof body.entryEventId === "string") {
          const entry = await loadTypedEvent(tenant.db, tenant.orgId, before, body.entryEventId, "entered");
          next.entryEventId = entry._id;
          next.entryTimestamp = entry.sourceTimestamp;
        } else throw new HttpError(400, "entryEventId must be an event id or null", "VALIDATION_ERROR");
      }
      if ("exitEventId" in body) {
        if (body.exitEventId === null) {
          next.exitEventId = null;
          next.exitTimestamp = null;
        } else if (typeof body.exitEventId === "string") {
          const exit = await loadTypedEvent(tenant.db, tenant.orgId, before, body.exitEventId, "exited");
          next.exitEventId = exit._id;
          next.exitTimestamp = exit.sourceTimestamp;
        } else throw new HttpError(400, "exitEventId must be an event id or null", "VALIDATION_ERROR");
      }
      next.durationSeconds = next.entryTimestamp && next.exitTimestamp ? durationBetween(next.entryTimestamp, next.exitTimestamp) : null;
      if (body.status !== undefined) {
        if (typeof body.status !== "string" || !STATUSES.includes(body.status as VisitStatus)) {
          throw new HttpError(400, "status is invalid", "VALIDATION_ERROR");
        }
        if (body.status === "closed" && next.durationSeconds === null) {
          throw new HttpError(400, "A closed visit needs entry and exit events", "INVALID_VISIT");
        }
        next.status = body.status as VisitStatus;
      } else if (next.durationSeconds !== null) next.status = "closed";
      else if (before.status === "closed") next.status = "incomplete";
      if (body.applyToEvents === true && next.personId) {
        const eventIds = [next.entryEventId, next.exitEventId].filter((eventId): eventId is ObjectId => eventId !== null);
        if (eventIds.length > 0) {
          await tenant.db.collection(VideoCollections.events).updateMany(
            { _id: { $in: eventIds }, organizationId: tenant.orgId },
            { $set: { personId: next.personId, reviewStatus: "corrected" } },
          );
        }
      }
      const after = await saveVisit(tenant, before, next, noteFrom(body.note));
      return json({ visit: publicVisit(after) });
    }),
  );
}

async function saveVisit(tenant: TenantContext, before: StoredVisit, next: StoredVisit, note: string): Promise<StoredVisit> {
  const changed =
    !sameId(before.personId, next.personId) ||
    !sameId(before.entryEventId, next.entryEventId) ||
    !sameId(before.exitEventId, next.exitEventId) ||
    before.status !== next.status ||
    before.durationSeconds !== next.durationSeconds;
  if (!changed) return before;
  const correction: CorrectionRecord = {
    at: new Date(),
    actorId: tenant.actor.userId.toHexString(),
    note,
    personId: next.personId?.toHexString() ?? null,
  };
  const after: StoredVisit = { ...next, corrections: [...(before.corrections ?? []), correction] };
  await tenant.db.collection(VideoCollections.visits).updateOne(
    { _id: before._id, organizationId: tenant.orgId },
    {
      $set: {
        personId: after.personId,
        entryEventId: after.entryEventId,
        exitEventId: after.exitEventId,
        entryTimestamp: after.entryTimestamp,
        exitTimestamp: after.exitTimestamp,
        durationSeconds: after.durationSeconds,
        status: after.status,
      },
      $push: { corrections: correction },
    } as never,
  );
  await auditMutation(tenant, "visit.correct", "visit", before._id.toHexString(), publicVisit(before), publicVisit(after));
  return after;
}

async function findVisit(db: Db, organizationId: ObjectId, id: ObjectId): Promise<StoredVisit | null> {
  return db.collection<StoredVisit>(VideoCollections.visits).findOne({ _id: id, organizationId });
}

async function loadExit(db: Db, organizationId: ObjectId, visit: StoredVisit, eventId: string): Promise<StoredEvent> {
  return loadTypedEvent(db, organizationId, visit, eventId, "exited");
}

async function loadTypedEvent(
  db: Db,
  organizationId: ObjectId,
  visit: StoredVisit,
  eventId: string,
  eventType: "entered" | "exited",
): Promise<StoredEvent> {
  const id = requireObjectId(eventId, "INVALID_EVENT_ID");
  const event = await db.collection<StoredEvent>(VideoCollections.events).findOne({ _id: id, organizationId });
  if (!event || event.eventType !== eventType || !event.locationId.equals(visit.locationId)) {
    throw new HttpError(400, `${eventType === "entered" ? "entryEventId" : "exitEventId"} must match this location`, "VALIDATION_ERROR");
  }
  return event;
}

async function resolvePerson(db: Db, organizationId: ObjectId, value: unknown): Promise<ObjectId | null> {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "personId must be a person id or null", "VALIDATION_ERROR");
  const id = requireObjectId(value, "INVALID_PERSON_ID");
  const person = await findPerson(db, organizationId, id);
  if (!person || person.status === "deleted") throw new HttpError(400, "personId is not in this organization", "VALIDATION_ERROR");
  return id;
}

function durationBetween(entry: Date, exit: Date): number {
  const seconds = (exit.getTime() - entry.getTime()) / 1000;
  if (seconds < 0) throw new HttpError(400, "Exit is before entry", "INVALID_VISIT");
  return seconds;
}

function sameId(left: ObjectId | null, right: ObjectId | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function noteFrom(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  return boundedString(value, "note", 500);
}
