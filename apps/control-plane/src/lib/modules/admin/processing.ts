import type { Db } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { describeRuns, samplesNear } from "@/lib/features/video-processing/diagnostics";
import { queueDirectionCount } from "@/lib/features/video-processing/direction-count";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { streamRecording } from "@/lib/features/video-processing/video-file/stream";
import { tagLog } from "@/lib/log";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { accessIn, isSuperadmin, requireAuth, requireSuperadmin, withRequest, type Actor, type RequestContext } from "@/lib/middleware/tenant";
import { describeJobs } from "@/lib/modules/admin/jobs";
import { PremisesCollections, type CameraDoc } from "@/lib/modules/premises/documents";
import type { OrganizationDoc } from "@/lib/types";
import { requireObjectId } from "@/lib/validate";

// What happened to one recording of any tenant. The footage, what was seen in it, and the names a tenant gave
// stay closed until the superadmin assumes a role there that may see cameras.

type Found = { file: VideoFileDoc; organization: OrganizationDoc | null };

/** By the ID of a recording or of one of its jobs. */
async function find(db: Db, idParam: string): Promise<Found> {
  const id = requireObjectId(idParam, "INVALID_VIDEO_ID");
  const files = db.collection<VideoFileDoc>(VideoCollections.files);
  let file = await files.findOne({ _id: id });
  if (!file) {
    const job = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).findOne({ _id: id });
    file = job && await files.findOne({ _id: job.videoFileId, organizationId: job.organizationId });
  }
  if (!file) throw new HttpError(404, "No recording or job has this ID", "VIDEO_NOT_FOUND");
  tagLog({ organizationId: file.organizationId.toHexString() });
  const organization = await db.collection<OrganizationDoc>("organizations").findOne({ _id: file.organizationId });
  return { file, organization };
}

async function mayWatch(db: Db, actor: Actor, { file, organization }: Found): Promise<boolean> {
  return organization?.status === "active" && (await accessIn(db, actor, file.organizationId)).permissions.has("camera.view");
}

async function openFootage(ctx: RequestContext, actor: Actor, idParam: string): Promise<VideoFileDoc> {
  const found = await find(ctx.db, idParam);
  if (!await mayWatch(ctx.db, actor, found)) throw new HttpError(403, "Assume a role that can see cameras to open the footage", "ROLE_REQUIRED");
  if (found.file.status === "deleted") throw new HttpError(404, "Recording not found", "VIDEO_NOT_FOUND");
  return found.file;
}

function privately(response: Response): Response {
  response.headers.set("cache-control", "private, no-store");
  return response;
}

export function getProcessing(request: Request, idParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const found = await find(ctx.db, idParam);
    const { file, organization } = found;
    const [runs, named, failed] = await Promise.all([
      describeRuns(ctx.db, file, new URL(request.url).searchParams.get("version")),
      mayWatch(ctx.db, actor, found),
      ctx.db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({ organizationId: file.organizationId, videoFileId: file._id, status: "failed" }).toArray(),
    ]);
    const [camera, retries] = await Promise.all([
      named ? ctx.db.collection<CameraDoc>(PremisesCollections.cameras).findOne({ _id: file.cameraId, organizationId: file.organizationId }) : null,
      describeJobs(ctx.db, failed),
    ]);
    return privately(json({
      ...runs,
      recording: {
        ...runs.recording,
        organizationId: file.organizationId.toHexString(),
        organization: organization?.name ?? null,
        name: named ? file.originalName ?? null : null,
        camera: camera?.name ?? null,
      },
      jobs: runs.jobs.map((job) => ({ ...job, canRetry: retries.some((item) => item.id === job.id && item.canRetry) })),
      /** Whether the player may open. */
      footage: named && (file.status ?? "ready") === "ready",
      whyNotCount: whyNotCount(found, runs.jobs.find((job) => job.kind === "direction-count")?.status),
    }));
  });
}

export function processingSamples(request: Request, idParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const file = await openFootage(ctx, await requireSuperadmin(ctx), idParam);
    const params = new URL(request.url).searchParams;
    const start = Number(params.get("start") ?? 0);
    if (!Number.isFinite(start) || start < 0) throw new HttpError(400, "Invalid clip time", "INVALID_TIME");
    return privately(json({ frames: await samplesNear(ctx.db, file, requireObjectId(params.get("job") ?? "", "INVALID_JOB_ID"), start) }));
  });
}

/** A player asks for many small ranges, so this does not count towards the request limit. */
export function processingMedia(request: Request, idParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireAuth(ctx);
    if (actor.type !== "user" || !(await isSuperadmin(ctx.db, actor.userId))) throw new HttpError(403, "Superadmin required", "INSUFFICIENT_PERMISSION");
    return privately(await streamRecording(request, await openFootage(ctx, actor, idParam)));
  });
}

/** Queues a new door count and keeps the earlier runs. A failed count of the present version is tried again instead. */
export function countAgain(request: Request, idParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const found = await find(ctx.db, idParam);
    const { file } = found;
    const latest = await ctx.db.collection<ProcessingJobDoc>(VideoCollections.jobs).findOne(
      { organizationId: file.organizationId, videoFileId: file._id, kind: "direction-count" }, { sort: { createdAt: -1, _id: -1 } });
    const reason = whyNotCount(found, latest?.status);
    if (reason) throw new HttpError(409, reason, "VIDEO_NOT_READY");
    const job = await queueDirectionCount(ctx.db, file, true, ctx.requestId);
    await logAudit(ctx.db, {
      organizationId: file.organizationId,
      actor: { userId: actor.userId.toHexString(), type: "user" },
      action: "video.count",
      resourceType: "videoFile",
      resourceId: file._id.toHexString(),
      before: null,
      after: { status: job.status },
      metadata: requestMeta(ctx.request, ctx.requestId),
    });
    return json({ jobId: job._id.toHexString(), version: job.pipelineVersion }, 202);
  });
}

function whyNotCount({ file, organization }: Found, latest: string | undefined): string {
  if (organization?.status !== "active") return "Activate this tenant before counting again.";
  if ((file.status ?? "ready") !== "ready") return "This recording cannot be counted.";
  if (!file.durationSeconds) return "The length of this recording is unknown.";
  return latest === "queued" || latest === "running" ? "A count is already waiting or running." : "";
}
