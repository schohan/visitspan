import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json, rethrowDuplicate } from "@/lib/errors";
import { auditMutation, runTenant, withRequest } from "@/lib/middleware/tenant";
import {
  PremisesCollections,
  publicLocation,
  type LocationDoc,
  type OperatingHours,
} from "@/lib/modules/premises/documents";
import { boundedString, isDuplicateKey, jsonBody, optionalBounded, requireTimezone } from "@/lib/modules/premises/shared";
import { LOCATION_TYPES, type LocationType } from "@/lib/modules/premises/wording";
import { isRecord, pageArgs, requireName, requireObjectId } from "@/lib/validate";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export function listLocations(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "location.view", async (tenant) => {
      const { limit, cursor } = pageArgs(new URL(request.url));
      const filter: Record<string, unknown> = { organizationId: tenant.orgId };
      if (cursor) filter._id = { $gt: cursor };
      const items = await tenant.db
        .collection<LocationDoc>(PremisesCollections.locations)
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: items.map(publicLocation),
        nextCursor: items.length === limit ? items[items.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export function createLocation(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "location.manage", async (tenant) => {
      const body = await jsonBody(request);
      const location = buildLocation(tenant.orgId, body);
      try {
        await tenant.db.collection<LocationDoc>(PremisesCollections.locations).insertOne(location);
      } catch (error) {
        rethrowDuplicate(error, "Location name already exists", "NAME_TAKEN");
      }
      await auditMutation(tenant, "location.create", "location", location._id.toHexString(), null, publicLocation(location));
      return json({ location: publicLocation(location) }, 201);
    }),
  );
}

export function updateLocation(request: Request, orgId: string, locationId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "location.manage", async (tenant) => {
      const id = requireObjectId(locationId, "INVALID_LOCATION_ID");
      const before = await findLocation(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Location not found", "LOCATION_NOT_FOUND");
      const body = await jsonBody(request);
      const next = applyLocationPatch(before, body);
      try {
        await tenant.db.collection<LocationDoc>(PremisesCollections.locations).replaceOne(
          { _id: id, organizationId: tenant.orgId },
          next,
        );
      } catch (error) {
        if (isDuplicateKey(error)) rethrowDuplicate(error, "Location name already exists", "NAME_TAKEN");
        throw error;
      }
      await auditMutation(tenant, "location.update", "location", id.toHexString(), publicLocation(before), publicLocation(next));
      return json({ location: publicLocation(next) });
    }),
  );
}

export function deactivateLocation(request: Request, orgId: string, locationId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "location.manage", async (tenant) => {
      const id = requireObjectId(locationId, "INVALID_LOCATION_ID");
      const before = await findLocation(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Location not found", "LOCATION_NOT_FOUND");
      const next: LocationDoc = { ...before, status: "inactive", updatedAt: new Date() };
      await tenant.db.collection<LocationDoc>(PremisesCollections.locations).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { status: "inactive", updatedAt: next.updatedAt } },
      );
      await auditMutation(tenant, "location.deactivate", "location", id.toHexString(), publicLocation(before), publicLocation(next));
      return json({ location: publicLocation(next) });
    }),
  );
}

export async function findLocation(db: Db, organizationId: ObjectId, id: ObjectId): Promise<LocationDoc | null> {
  return db.collection<LocationDoc>(PremisesCollections.locations).findOne({ _id: id, organizationId });
}

export async function requireActiveLocation(db: Db, organizationId: ObjectId, id: ObjectId): Promise<LocationDoc> {
  const location = await findLocation(db, organizationId, id);
  if (!location) throw new HttpError(404, "Location not found", "LOCATION_NOT_FOUND");
  if (location.status !== "active") throw new HttpError(409, "Location is inactive", "LOCATION_INACTIVE");
  return location;
}

function buildLocation(organizationId: ObjectId, body: Record<string, unknown>): LocationDoc {
  const now = new Date();
  return {
    _id: new ObjectId(),
    organizationId,
    name: requireName(body.name),
    type: body.type === undefined ? "other" : parseType(body.type),
    address: optionalBounded(body.address, "address", 200) ?? "",
    timezone: body.timezone === undefined ? "UTC" : requireTimezone(body.timezone),
    configuration: { operatingHours: parseHours(body.operatingHours), samplingFps: parseSampling(body.samplingFps), capacity: parseCapacity(body.capacity) },
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
}

function applyLocationPatch(before: LocationDoc, body: Record<string, unknown>): LocationDoc {
  const next: LocationDoc = { ...before, updatedAt: new Date() };
  if (body.name !== undefined) next.name = requireName(body.name);
  if (body.type !== undefined) next.type = parseType(body.type);
  if (body.address !== undefined) next.address = optionalBounded(body.address, "address", 200) ?? "";
  if (body.timezone !== undefined) next.timezone = requireTimezone(body.timezone);
  if (body.operatingHours !== undefined || body.samplingFps !== undefined || body.capacity !== undefined) {
    next.configuration = {
      operatingHours: body.operatingHours !== undefined ? parseHours(body.operatingHours) : before.configuration.operatingHours,
      samplingFps: body.samplingFps !== undefined ? parseSampling(body.samplingFps) : before.configuration.samplingFps ?? null,
      capacity: body.capacity !== undefined ? parseCapacity(body.capacity) : before.configuration.capacity ?? null,
    };
  }
  if (body.status !== undefined) next.status = body.status === "active" || body.status === "inactive" ? body.status : invalidStatus();
  if (
    next.name === before.name &&
    next.type === before.type &&
    next.address === before.address &&
    next.timezone === before.timezone &&
    next.status === before.status &&
    JSON.stringify(next.configuration) === JSON.stringify(before.configuration)
  ) {
    throw new HttpError(400, "No changes", "VALIDATION_ERROR");
  }
  return next;
}

function invalidStatus(): never {
  throw new HttpError(400, "status must be active or inactive", "VALIDATION_ERROR");
}

function parseType(value: unknown): LocationType {
  const type = LOCATION_TYPES.find((item) => item === value);
  if (!type) throw new HttpError(400, `type must be one of ${LOCATION_TYPES.join(", ")}`, "VALIDATION_ERROR");
  return type;
}

function parseCapacity(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1_000_000) {
    throw new HttpError(400, "capacity must be a whole number from 1 to 1000000, or null", "VALIDATION_ERROR");
  }
  return value;
}

function parseSampling(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 30) {
    throw new HttpError(400, "samplingFps must be a number from above 0 through 30", "VALIDATION_ERROR");
  }
  return value;
}

function parseHours(value: unknown): OperatingHours | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new HttpError(400, "operatingHours must be an object", "VALIDATION_ERROR");
  const start = boundedString(value.start, "operatingHours.start", 5);
  const end = boundedString(value.end, "operatingHours.end", 5);
  if (!CLOCK.test(start) || !CLOCK.test(end)) {
    throw new HttpError(400, "operatingHours must use HH:MM", "VALIDATION_ERROR");
  }
  return { start, end };
}
