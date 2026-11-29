import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { auditMutation, runTenant, withRequest } from "@/lib/middleware/tenant";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { publicEvent, type CorrectionRecord, type StoredEvent } from "@/lib/modules/premises/documents";
import { findPerson } from "@/lib/modules/premises/people";
import { boundedString, jsonBody, optionalQueryDate, optionalQueryId } from "@/lib/modules/premises/shared";
import { pageArgs, requireObjectId } from "@/lib/validate";

export function listEvents(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "event.view", async (tenant) => {
      const url = new URL(request.url);
      const { limit, cursor } = pageArgs(url);
      const filter = eventFilter(tenant.orgId, url);
      if (cursor) filter._id = { $gt: cursor };
      const items = await tenant.db
        .collection<StoredEvent>(VideoCollections.events)
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: items.map(publicEvent),
        nextCursor: items.length === limit ? items[items.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export function getEvent(request: Request, orgId: string, eventId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "event.view", async (tenant) => {
      const event = await findEvent(tenant, requireObjectId(eventId, "INVALID_EVENT_ID"));
      if (!event) throw new HttpError(404, "Event not found", "EVENT_NOT_FOUND");
      return json({ event: publicEvent(event) });
    }),
  );
}

export function correctEvent(request: Request, orgId: string, eventId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "event.correct", async (tenant) => {
      const id = requireObjectId(eventId, "INVALID_EVENT_ID");
      const before = await findEvent(tenant, id);
      if (!before) throw new HttpError(404, "Event not found", "EVENT_NOT_FOUND");
      const body = await jsonBody(request);
      if (!("personId" in body)) throw new HttpError(400, "personId is required", "VALIDATION_ERROR");
      const personId = await resolvePerson(tenant.db, tenant.orgId, body.personId);
      const note = body.note === undefined ? "" : boundedString(body.note, "note", 500);
      const samePerson =
        (before.personId === null && personId === null) ||
        (before.personId !== null && personId !== null && before.personId.equals(personId));
      if (samePerson && (before.corrections?.at(-1)?.note ?? "") === note && before.reviewStatus === "corrected") {
        return json({ event: publicEvent(before) });
      }
      const correction: CorrectionRecord = {
        at: new Date(),
        actorId: tenant.actor.userId.toHexString(),
        note,
        personId: personId?.toHexString() ?? null,
      };
      await tenant.db.collection(VideoCollections.events).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { personId, reviewStatus: "corrected" }, $push: { corrections: correction } } as never,
      );
      const after: StoredEvent = {
        ...before,
        personId,
        reviewStatus: "corrected",
        corrections: [...(before.corrections ?? []), correction],
      };
      await auditMutation(tenant, "event.correct", "personEvent", id.toHexString(), publicEvent(before), publicEvent(after));
      return json({ event: publicEvent(after) });
    }),
  );
}

async function findEvent(
  tenant: { db: import("mongodb").Db; orgId: ObjectId },
  id: ObjectId,
): Promise<StoredEvent | null> {
  return tenant.db.collection<StoredEvent>(VideoCollections.events).findOne({ _id: id, organizationId: tenant.orgId });
}

async function resolvePerson(db: import("mongodb").Db, organizationId: ObjectId, value: unknown): Promise<ObjectId | null> {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "personId must be a person id or null", "VALIDATION_ERROR");
  const id = requireObjectId(value, "INVALID_PERSON_ID");
  const person = await findPerson(db, organizationId, id);
  if (!person || person.status === "deleted") throw new HttpError(400, "personId is not in this organization", "VALIDATION_ERROR");
  return id;
}

export function eventFilter(organizationId: ObjectId, url: URL, eventType?: "entered" | "exited"): Record<string, unknown> {
  const filter: Record<string, unknown> = { organizationId };
  const locationId = optionalQueryId(url, "locationId");
  const cameraId = optionalQueryId(url, "cameraId");
  const personId = optionalQueryId(url, "personId");
  if (locationId) filter.locationId = locationId;
  if (cameraId) filter.cameraId = cameraId;
  if (personId) filter.personId = personId;
  if (url.searchParams.get("unmatched") === "true") filter.personId = null;
  const requested = url.searchParams.get("eventType");
  const type = eventType ?? (requested === "entered" || requested === "exited" ? requested : null);
  if (requested && !type) throw new HttpError(400, "eventType must be entered or exited", "VALIDATION_ERROR");
  if (type) filter.eventType = type;
  const from = optionalQueryDate(url, "from");
  const to = optionalQueryDate(url, "to");
  if (from && to && from.getTime() > to.getTime()) throw new HttpError(400, "from is after to", "VALIDATION_ERROR");
  if (from || to) {
    const range: Record<string, Date> = {};
    if (from) range.$gte = from;
    if (to) range.$lte = to;
    filter.sourceTimestamp = range;
  }
  return filter;
}
