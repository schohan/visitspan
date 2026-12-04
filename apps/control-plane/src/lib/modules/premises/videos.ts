import { unlink } from "node:fs/promises";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import {
  activePipeline,
  findCameraForOrg,
  findLocationForOrg,
  publicVideo,
  queueVideoJobs,
  saveAndRegisterVideo,
} from "@/lib/features/video-processing/intake";
import { queueDirectionCount } from "@/lib/features/video-processing/direction-count";
import { resumePipeline, type ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { resolveLocalPath } from "@/lib/load-env";
import { auditMutation, runTenant, withRequest, type TenantContext } from "@/lib/middleware/tenant";
import { pageArgs, requireObjectId } from "@/lib/validate";

export function listVideos(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.view", async (tenant) => {
      const url = new URL(request.url);
      const { limit, cursor } = pageArgs(url);
      const filter: Record<string, unknown> = { organizationId: tenant.orgId, status: { $ne: "deleted" } };
      const cameraId = url.searchParams.get("cameraId");
      if (cameraId) filter.cameraId = requireObjectId(cameraId, "INVALID_CAMERA_ID");
      if (cursor) filter._id = { $gt: cursor };
      const files = await tenant.db.collection<VideoFileDoc>(VideoCollections.files).find(filter).sort({ _id: 1 }).limit(limit).toArray();
      const jobs = await jobsByFile(tenant.db, tenant.orgId, files.map((file) => file._id));
      return json({
        items: files.map((file) => publicVideo(file, jobs.get(file._id.toHexString()) ?? [])),
        nextCursor: files.length === limit ? files[files.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export function uploadVideos(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.manage", async (tenant) => {
      const form = await request.formData();
      const countOnly = form.get("mode") !== "line-crossing";
      const camera = await findCameraForOrg(tenant.db, tenant.orgId, requireObjectId(String(form.get("cameraId") ?? ""), "INVALID_CAMERA_ID"));
      if (!camera || camera.status !== "active") throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      const location = await findLocationForOrg(tenant.db, tenant.orgId, camera.locationId);
      if (!location) throw new HttpError(404, "Location not found", "LOCATION_NOT_FOUND");
      const files = form.getAll("file").filter((value): value is File => value instanceof File);
      if (files.length === 0 || files.length > 8) throw new HttpError(400, "Attach 1 to 8 recordings", "VALIDATION_ERROR");
      const sourceStart = parseOptionalDate(form.get("sourceStart"), "sourceStart");
      // Multipart file parts do not include the original File.lastModified value.
      const modifiedFields = form.getAll("fileLastModified");
      if (modifiedFields.length !== 0 && modifiedFields.length !== files.length) {
        throw new HttpError(400, "Send one fileLastModified field per file", "VALIDATION_ERROR");
      }
      const modifiedTimes = modifiedFields.map((value) => parseOptionalDate(value, "fileLastModified"));
      const pipeline = countOnly ? null : await activePipeline(tenant.db, tenant.orgId);
      const items = [];
      for (const [index, file] of files.entries()) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const saved = await saveAndRegisterVideo(tenant.db, {
          organization: tenant.org,
          camera,
          location,
          bytes,
          filename: file.name,
          sourceStart,
          fileLastModified: modifiedTimes[index],
          pipeline,
          countOnly,
        });
        const count = countOnly && (saved.file.status ?? "ready") === "ready"
          ? await queueDirectionCount(tenant.db, saved.file)
          : null;
        const jobs = count ? [count, ...saved.jobs] : saved.jobs;
        items.push({ ...publicVideo(saved.file, jobs), created: saved.created });
        await auditMutation(tenant, saved.created ? "video.upload" : "video.duplicate", "videoFile", saved.file._id.toHexString(), null, {
          status: saved.file.status ?? "ready",
          unsupported: saved.unsupported,
        });
      }
      const unsupported = items.some((item) => item.status === "unsupported");
      return json({ items }, unsupported ? 422 : 201);
    }),
  );
}

export function reprocessVideo(request: Request, orgId: string, videoId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.manage", async (tenant) => {
      const file = await findVideo(tenant.db, tenant.orgId, requireObjectId(videoId, "INVALID_VIDEO_ID"));
      if (!file || file.status === "deleted") throw new HttpError(404, "Recording not found", "VIDEO_NOT_FOUND");
      if (file.status === "unsupported") throw new HttpError(422, file.unsupportedReason ?? "Recording is unsupported", "VIDEO_UNSUPPORTED");
      const body = await readOptionalJson(request);
      if (body.mode !== "line-crossing" && typeof body.pipelineVersion !== "string") {
        return queueDoorCount(tenant, file, true);
      }
      const camera = await findCameraForOrg(tenant.db, tenant.orgId, file.cameraId);
      const location = camera ? await findLocationForOrg(tenant.db, tenant.orgId, camera.locationId) : null;
      if (!camera || !location) throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      const pipeline = await activePipeline(tenant.db, tenant.orgId);
      const pipelineVersion = typeof body.pipelineVersion === "string" && body.pipelineVersion.trim() ? body.pipelineVersion.trim() : pipeline?.versionLabel ?? `reprocess-${Date.now()}`;
      const jobs = await queueVideoJobs(tenant.db, {
        organization: tenant.org,
        camera,
        location,
        file,
        pipeline,
        pipelineVersion,
      });
      if (jobs.length === 0) throw new HttpError(409, "Add an entry line on the camera before processing", "BOUNDARY_REQUIRED");
      await auditMutation(tenant, "video.reprocess", "videoFile", file._id.toHexString(), null, { pipelineVersion, jobs: jobs.length });
      const stored = await jobsByFile(tenant.db, tenant.orgId, [file._id]);
      return json({ video: publicVideo(file, stored.get(file._id.toHexString()) ?? jobs) });
    }),
  );
}

export function processVideo(request: Request, orgId: string, videoId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.manage", async (tenant) => {
      const file = await findVideo(tenant.db, tenant.orgId, requireObjectId(videoId, "INVALID_VIDEO_ID"));
      if (!file || file.status === "deleted") throw new HttpError(404, "Recording not found", "VIDEO_NOT_FOUND");
      if (file.status === "unsupported") throw new HttpError(422, file.unsupportedReason ?? "Recording is unsupported", "VIDEO_UNSUPPORTED");
      const body = await readOptionalJson(request);
      if (body.mode !== "line-crossing") return queueDoorCount(tenant, file);
      const camera = await findCameraForOrg(tenant.db, tenant.orgId, file.cameraId);
      const location = camera ? await findLocationForOrg(tenant.db, tenant.orgId, camera.locationId) : null;
      if (!camera || !location) throw new HttpError(404, "Camera not found", "CAMERA_NOT_FOUND");
      const pipeline = await activePipeline(tenant.db, tenant.orgId);
      const version = await ensureRunnableJobs(tenant.db, {
        organization: tenant.org,
        camera,
        location,
        file,
        pipeline,
      });
      if (!version) {
        throw new HttpError(409, "Add an entry line on the camera before processing", "BOUNDARY_REQUIRED");
      }
      const stored = await jobsByFile(tenant.db, tenant.orgId, [file._id]);
      await auditMutation(tenant, "video.process", "videoFile", file._id.toHexString(), null, { pipelineVersion: version });
      return json({ video: publicVideo(file, stored.get(file._id.toHexString()) ?? []) }, 202);
    }),
  );
}

async function queueDoorCount(tenant: TenantContext, file: VideoFileDoc, refresh = false): Promise<Response> {
  if ((file.status ?? "ready") !== "ready") throw new HttpError(409, "Recording is not ready", "VIDEO_NOT_READY");
  const count = await queueDirectionCount(tenant.db, file, refresh);
  await auditMutation(tenant, "video.count", "videoFile", file._id.toHexString(), null, { status: count.status });
  const stored = await jobsByFile(tenant.db, tenant.orgId, [file._id]);
  return json({ video: publicVideo(file, stored.get(file._id.toHexString()) ?? [count]) }, 202);
}

export function deleteVideo(request: Request, orgId: string, videoId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "camera.manage", async (tenant) => {
      const id = requireObjectId(videoId, "INVALID_VIDEO_ID");
      const file = await findVideo(tenant.db, tenant.orgId, id);
      if (!file || file.status === "deleted") throw new HttpError(404, "Recording not found", "VIDEO_NOT_FOUND");
      const jobs = await tenant.db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({ videoFileId: id }).toArray();
      const jobIds = jobs.map((job) => job._id);
      if (jobIds.length > 0) {
        const frames = await tenant.db.collection<{ imagePath?: string | null }>(VideoCollections.frames).find({ processingJobId: { $in: jobIds } }).toArray();
        for (const frame of frames) {
          if (frame.imagePath) await unlink(resolveLocalPath(frame.imagePath)).catch(() => undefined);
        }
        await tenant.db.collection(VideoCollections.frames).deleteMany({ processingJobId: { $in: jobIds } });
      }
      const deletedAt = new Date();
      await tenant.db.collection<VideoFileDoc>(VideoCollections.files).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { status: "deleted", deletedAt, storageKey: "", normalizedKey: null } },
      );
      await tenant.db.collection(VideoCollections.diagnostics).deleteMany({ organizationId: tenant.orgId, videoFileId: id });
      for (const key of [file.storageKey, file.normalizedKey]) {
        if (key) await unlink(resolveLocalPath(key)).catch(() => undefined);
      }
      await auditMutation(tenant, "video.delete", "videoFile", id.toHexString(), { status: file.status ?? "ready" }, { status: "deleted", deletedAt: deletedAt.toISOString() });
      return json({ deleted: true });
    }),
  );
}

async function ensureRunnableJobs(
  db: Db,
  input: Parameters<typeof queueVideoJobs>[1],
): Promise<string | null> {
  const jobs = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({ videoFileId: input.file._id, organizationId: input.organization._id, kind: { $ne: "direction-count" } }).sort({ _id: 1 }).toArray();
  const version = latestPipelineVersion(jobs);
  const latest = version ? jobs.filter((job) => job.pipelineVersion === version) : [];
  if (!version || latest.every((job) => job.status === "completed")) {
    const pipelineVersion = `manual-${latest[0]?._id ?? input.file._id}`;
    const created = await queueVideoJobs(db, { ...input, pipelineVersion });
    return created.length > 0 ? pipelineVersion : null;
  }
  await db.collection<ProcessingJobDoc>(VideoCollections.jobs).updateMany(
    { organizationId: input.organization._id, videoFileId: input.file._id, pipelineVersion: version, status: "failed" },
    { $set: { status: "queued", error: null, completedAt: null } },
  );
  await resumePipeline(db, input.organization._id, input.file._id, version);
  return version;
}

function latestPipelineVersion(jobs: ProcessingJobDoc[]): string | null {
  let best: ProcessingJobDoc | null = null;
  for (const job of jobs) {
    if (!best || job.createdAt.getTime() >= best.createdAt.getTime()) best = job;
  }
  return best?.pipelineVersion ?? null;
}

async function findVideo(db: Db, organizationId: ObjectId, id: ObjectId): Promise<VideoFileDoc | null> {
  return db.collection<VideoFileDoc>(VideoCollections.files).findOne({ _id: id, organizationId });
}

async function jobsByFile(db: Db, organizationId: ObjectId, ids: ObjectId[]): Promise<Map<string, ProcessingJobDoc[]>> {
  const map = new Map<string, ProcessingJobDoc[]>();
  if (ids.length === 0) return map;
  const jobs = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({ organizationId, videoFileId: { $in: ids } }).toArray();
  for (const job of jobs) {
    const key = job.videoFileId.toHexString();
    const list = map.get(key) ?? [];
    list.push(job);
    map.set(key, list);
  }
  return map;
}

function parseOptionalDate(value: FormDataEntryValue | null, field: string): Date | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `${field} must be a timestamp`, "VALIDATION_ERROR");
  return date;
}

async function readOptionalJson(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return {};
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
