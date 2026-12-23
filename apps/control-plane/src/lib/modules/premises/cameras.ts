import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json, rethrowDuplicate } from "@/lib/errors";
import { auditMutation, runTenant, withRequest } from "@/lib/middleware/tenant";
import { probeTcp } from "@/lib/modules/premises/connect";
import {
  CAMERA_ROLES,
  PremisesCollections,
  publicCamera,
  type CameraDoc,
  type CameraHealth,
  type CameraProcessing,
  type CameraRole,
  type CameraSecretDoc,
  type DetectionZone,
  type PublicStream,
} from "@/lib/modules/premises/documents";
import { requireActiveLocation } from "@/lib/modules/premises/locations";
import { openSecret, sealSecret } from "@/lib/modules/premises/secrets";
import { boundedString, isDuplicateKey, jsonBody, oneOf, optionalBounded, optionalQueryId } from "@/lib/modules/premises/shared";
import { isRecord, pageArgs, parseObjectId, requireName, requireObjectId } from "@/lib/validate";

const STORAGE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/;

export function listCameras(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.view", async (tenant) => {
      const url = new URL(request.url);
      const { limit, cursor } = pageArgs(url);
      const filter: Record<string, unknown> = { organizationId: tenant.orgId };
      const locationId = optionalQueryId(url, "locationId");
      if (locationId) filter.locationId = locationId;
      if (cursor) filter._id = { $gt: cursor };
      const items = await tenant.db
        .collection<CameraDoc>(PremisesCollections.cameras)
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: items.map(publicCamera),
        nextCursor: items.length === limit ? items[items.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export function createCamera(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.manage", async (tenant) => {
      const body = await jsonBody(request);
      const locationId = requireObjectId(typeof body.locationId === "string" ? body.locationId : "", "INVALID_LOCATION_ID");
      await requireActiveLocation(tenant.db, tenant.orgId, locationId);
      const source = oneOf(body.source, "source", ["rtsp", "file"] as const);
      const described = describeSource(source, body);
      const now = new Date();
      const camera: CameraDoc = {
        _id: new ObjectId(),
        organizationId: tenant.orgId,
        locationId,
        name: requireName(body.name),
        role: oneOf(body.role, "role", CAMERA_ROLES),
        manufacturer: optionalBounded(body.manufacturer, "manufacturer", 80),
        model: optionalBounded(body.model, "model", 80),
        stream: described.stream,
        zones: parseZones(body.zones),
        processing: await parseProcessing(tenant.db, tenant.orgId, body.processing),
        retentionDays: parseRetentionDays(body.retentionDays),
        edgeDeviceId: optionalBounded(body.edgeDeviceId, "edgeDeviceId", 80),
        status: "active",
        health: unknownHealth(),
        createdAt: now,
        updatedAt: now,
      };
      try {
        await tenant.db.collection<CameraDoc>(PremisesCollections.cameras).insertOne(camera);
      } catch (error) {
        rethrowDuplicate(error, "Camera name already exists at this location", "NAME_TAKEN");
      }
      if (described.secret) await writeSecret(tenant.db, tenant.orgId, camera._id, described.secret, now);
      await auditMutation(tenant, "camera.create", "camera", camera._id.toHexString(), null, publicCamera(camera));
      return json({ camera: publicCamera(camera) }, 201);
    }),
  );
}

export function updateCamera(request: Request, orgId: string, cameraId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.manage", async (tenant) => {
      const id = requireObjectId(cameraId, "INVALID_CAMERA_ID");
      const before = await findCamera(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      const body = await jsonBody(request);
      const next: CameraDoc = { ...before, updatedAt: new Date() };
      if (body.name !== undefined) next.name = requireName(body.name);
      if (body.role !== undefined) next.role = oneOf(body.role, "role", CAMERA_ROLES);
      if (body.manufacturer !== undefined) next.manufacturer = optionalBounded(body.manufacturer, "manufacturer", 80);
      if (body.model !== undefined) next.model = optionalBounded(body.model, "model", 80);
      if (body.edgeDeviceId !== undefined) next.edgeDeviceId = optionalBounded(body.edgeDeviceId, "edgeDeviceId", 80);
      if (body.zones !== undefined) next.zones = parseZones(body.zones);
      if (body.processing !== undefined) next.processing = await parseProcessing(tenant.db, tenant.orgId, body.processing);
      if (body.retentionDays !== undefined) next.retentionDays = parseRetentionDays(body.retentionDays);
      if (body.status !== undefined) {
        if (body.status !== "active" && body.status !== "inactive") {
          throw new HttpError(400, "status must be active or inactive", "VALIDATION_ERROR");
        }
        next.status = body.status;
      }
      if (body.locationId !== undefined) {
        const locationId = requireObjectId(typeof body.locationId === "string" ? body.locationId : "", "INVALID_LOCATION_ID");
        await requireActiveLocation(tenant.db, tenant.orgId, locationId);
        next.locationId = locationId;
      }
      let secret: string | null = null;
      if (body.streamUri !== undefined || body.storageKey !== undefined || body.source !== undefined) {
        const source = body.source === undefined ? before.stream.source : oneOf(body.source, "source", ["rtsp", "file"] as const);
        const described = describeSource(source, body);
        next.stream = described.stream;
        secret = described.secret;
      }
      try {
        await tenant.db.collection<CameraDoc>(PremisesCollections.cameras).replaceOne(
          { _id: id, organizationId: tenant.orgId },
          next,
        );
      } catch (error) {
        if (isDuplicateKey(error)) rethrowDuplicate(error, "Camera name already exists at this location", "NAME_TAKEN");
        throw error;
      }
      if (secret) await writeSecret(tenant.db, tenant.orgId, id, secret, next.updatedAt);
      if (next.stream.source === "file" && before.stream.source === "rtsp") {
        await tenant.db.collection(PremisesCollections.secrets).deleteOne({ organizationId: tenant.orgId, cameraId: id });
      }
      await auditMutation(tenant, "camera.update", "camera", id.toHexString(), publicCamera(before), publicCamera(next));
      return json({ camera: publicCamera(next) });
    }),
  );
}

export function deactivateCamera(request: Request, orgId: string, cameraId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.manage", async (tenant) => {
      const id = requireObjectId(cameraId, "INVALID_CAMERA_ID");
      const before = await findCamera(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      const updatedAt = new Date();
      await tenant.db.collection<CameraDoc>(PremisesCollections.cameras).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { status: "inactive", updatedAt } },
      );
      const next = { ...before, status: "inactive" as const, updatedAt };
      await auditMutation(tenant, "camera.deactivate", "camera", id.toHexString(), publicCamera(before), publicCamera(next));
      return json({ camera: publicCamera(next) });
    }),
  );
}

export function cameraHealth(request: Request, orgId: string, cameraId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.view", async (tenant) => {
      const camera = await findCamera(tenant.db, tenant.orgId, requireObjectId(cameraId, "INVALID_CAMERA_ID"));
      if (!camera) throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      return json({ health: publicCamera(camera).health });
    }),
  );
}

export function testCameraConnection(request: Request, orgId: string, cameraId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.manage", async (tenant) => {
      const id = requireObjectId(cameraId, "INVALID_CAMERA_ID");
      const before = await findCamera(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      if (before.status !== "active") throw new HttpError(409, "Camera is inactive", "CAMERA_INACTIVE");
      const checkedAt = new Date();
      const probed = await probeCamera(tenant.db, tenant.orgId, before);
      const result = probed === "blocked" ? "offline" : probed;
      const health: CameraHealth = {
        status: result,
        lastCheckedAt: checkedAt,
        lastSuccessfulConnection: result === "online" ? checkedAt : before.health.lastSuccessfulConnection,
        detail: result === "online" ? null : before.stream.source === "file" ? "File source has no network stream" : probed === "blocked" ? "This address is on a private network, so it cannot be tested from here" : "unreachable",
      };
      if (result === "online" && before.stream.source === "file") {
        health.detail = "File source has no network stream";
      }
      if (result === "online" && before.stream.source === "rtsp") health.detail = null;
      await tenant.db.collection<CameraDoc>(PremisesCollections.cameras).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { health, updatedAt: checkedAt } },
      );
      const next = { ...before, health, updatedAt: checkedAt };
      await auditMutation(tenant, "camera.test", "camera", id.toHexString(), publicCamera(before).health, publicCamera(next).health);
      return json({ health: publicCamera(next).health });
    }),
  );
}

async function probeCamera(db: Db, organizationId: ObjectId, camera: CameraDoc): Promise<"online" | "offline" | "blocked"> {
  if (camera.stream.source === "file") return camera.stream.path ? "online" : "offline";
  const secret = await db.collection<CameraSecretDoc>(PremisesCollections.secrets).findOne({
    organizationId,
    cameraId: camera._id,
  });
  if (!secret) return "offline";
  const uri = openSecret(secret);
  const described = describeRtsp(uri);
  return probeTcp(described.host, described.port);
}

async function findCamera(db: Db, organizationId: ObjectId, id: ObjectId): Promise<CameraDoc | null> {
  return db.collection<CameraDoc>(PremisesCollections.cameras).findOne({ _id: id, organizationId });
}

async function writeSecret(db: Db, organizationId: ObjectId, cameraId: ObjectId, secret: string, updatedAt: Date) {
  const sealed = sealSecret(secret);
  await db.collection<CameraSecretDoc>(PremisesCollections.secrets).updateOne(
    { organizationId, cameraId },
    { $set: { ...sealed, organizationId, cameraId, updatedAt }, $setOnInsert: { _id: new ObjectId() } },
    { upsert: true },
  );
}

function describeSource(source: "rtsp" | "file", body: Record<string, unknown>): { stream: PublicStream; secret: string | null } {
  if (source === "file") {
    const storageKey = requireStorageKey(body.storageKey);
    return {
      stream: { source: "file", host: null, port: null, path: storageKey, hasCredentials: false },
      secret: null,
    };
  }
  const uri = boundedString(body.streamUri, "streamUri", 2000);
  const described = describeRtsp(uri);
  return { stream: described.stream, secret: uri };
}

function describeRtsp(uri: string): { stream: PublicStream; host: string; port: number } {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new HttpError(400, "streamUri must be an RTSP URL", "VALIDATION_ERROR");
  }
  if (url.protocol !== "rtsp:" && url.protocol !== "rtsps:") {
    throw new HttpError(400, "streamUri must use rtsp or rtsps", "VALIDATION_ERROR");
  }
  if (!url.hostname || url.hostname.length > 253) throw new HttpError(400, "streamUri needs a host", "VALIDATION_ERROR");
  const port = url.port ? Number(url.port) : url.protocol === "rtsps:" ? 322 : 554;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HttpError(400, "streamUri port is invalid", "VALIDATION_ERROR");
  }
  return {
    host: url.hostname,
    port,
    stream: {
      source: "rtsp",
      host: url.hostname,
      port,
      path: url.pathname || "/",
      hasCredentials: Boolean(url.username || url.password),
    },
  };
}

function requireStorageKey(value: unknown): string {
  const key = boundedString(value, "storageKey", 200);
  if (key.includes("..") || key.startsWith("/") || !STORAGE_KEY.test(key)) {
    throw new HttpError(400, "storageKey must be a relative object key", "VALIDATION_ERROR");
  }
  return key;
}

function parseZones(value: unknown): DetectionZone[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) throw new HttpError(400, "zones must be a list of at most 20", "VALIDATION_ERROR");
  return value.map((zone) => {
    if (!isRecord(zone)) throw new HttpError(400, "zone must be an object", "VALIDATION_ERROR");
    const kind = oneOf(zone.kind, "zone.kind", ["line", "zone"] as const);
    const points = parsePoints(zone.points, kind);
    const entryDirection =
      zone.entryDirection === undefined || zone.entryDirection === null
        ? null
        : oneOf(zone.entryDirection, "entryDirection", ["positive", "negative"] as const);
    return {
      id: optionalBounded(zone.id, "zone.id", 40) ?? new ObjectId().toHexString(),
      name: boundedString(zone.name, "zone.name", 80),
      kind,
      points,
      entryDirection,
    };
  });
}

function parsePoints(value: unknown, kind: "line" | "zone"): Array<{ x: number; y: number }> {
  if (!Array.isArray(value)) throw new HttpError(400, "zone points are required", "VALIDATION_ERROR");
  const minimum = kind === "line" ? 2 : 3;
  if (value.length < minimum || value.length > 16) {
    throw new HttpError(400, `A ${kind} needs ${minimum} to 16 points`, "VALIDATION_ERROR");
  }
  return value.map((point) => {
    if (!isRecord(point) || typeof point.x !== "number" || typeof point.y !== "number") {
      throw new HttpError(400, "zone points use x and y numbers from 0 to 1", "VALIDATION_ERROR");
    }
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) {
      throw new HttpError(400, "zone points use x and y numbers from 0 to 1", "VALIDATION_ERROR");
    }
    return { x: point.x, y: point.y };
  });
}

async function parseProcessing(db: Db, organizationId: ObjectId, value: unknown): Promise<CameraProcessing> {
  if (value === undefined || value === null) return { width: null, height: null, fps: null, pipelineId: null };
  if (!isRecord(value)) throw new HttpError(400, "processing must be an object", "VALIDATION_ERROR");
  const pipelineId = await resolvePipeline(db, organizationId, value.pipelineId);
  return {
    width: optionalDimension(value.width, "width"),
    height: optionalDimension(value.height, "height"),
    fps: optionalFps(value.fps),
    pipelineId,
  };
}

async function resolvePipeline(db: Db, organizationId: ObjectId, value: unknown): Promise<ObjectId | null> {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new HttpError(400, "pipelineId is invalid", "VALIDATION_ERROR");
  const id = parseObjectId(value);
  if (!id) throw new HttpError(400, "pipelineId is invalid", "VALIDATION_ERROR");
  const pipeline = await db.collection(PremisesCollections.pipelines).findOne({ _id: id, organizationId });
  if (!pipeline) throw new HttpError(400, "pipelineId is not in this organization", "VALIDATION_ERROR");
  return id;
}

function optionalDimension(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 160 || value > 3840) {
    throw new HttpError(400, `${field} must be a whole number from 160 to 3840`, "VALIDATION_ERROR");
  }
  return value;
}

function optionalFps(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 30) {
    throw new HttpError(400, "fps must be a number from above 0 through 30", "VALIDATION_ERROR");
  }
  return value;
}

function parseRetentionDays(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3650) {
    throw new HttpError(400, "retentionDays must be a whole number from 1 to 3650, or null", "VALIDATION_ERROR");
  }
  return value;
}

function unknownHealth(): CameraHealth {
  return { status: "unknown", lastCheckedAt: null, lastSuccessfulConnection: null, detail: null };
}

export type { CameraRole };
