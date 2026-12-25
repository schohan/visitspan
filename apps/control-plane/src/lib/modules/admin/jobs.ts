import type { Db, Filter } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { jobIsStalled, requeueFailedJob, resumePipeline, type JobStatus, type ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import { findVideoFile, type VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { withoutSecrets } from "@/lib/log";
import { logAudit, requestMeta } from "@/lib/middleware/audit";
import { requireSuperadmin, withRequest } from "@/lib/middleware/tenant";
import { findTenants } from "@/lib/modules/admin/find";
import { iso, type OrganizationDoc } from "@/lib/types";
import { pageArgs, requireObjectId } from "@/lib/validate";

type Run = Pick<ProcessingJobDoc, "organizationId" | "videoFileId" | "segmentIndex" | "kind" | "createdAt">;

const STATUSES: readonly JobStatus[] = ["queued", "running", "completed", "failed", "blocked"];

/** Video jobs of every tenant, newest first. Never names a recording or camera: that is workspace data. */
export function listJobs(request: Request): Promise<Response> {
  return withRequest(request, async (ctx) => {
    await requireSuperadmin(ctx);
    const url = new URL(request.url);
    const { limit, cursor } = pageArgs(url);
    const value = (name: string) => (url.searchParams.get(name) ?? "").trim();
    const status = STATUSES.find((name) => name === value("status"));
    if (value("status") && !status) throw new HttpError(400, "status is invalid", "VALIDATION_ERROR");

    const filter: Filter<ProcessingJobDoc> = {};
    if (cursor) filter._id = { $lt: cursor };
    if (status) filter.status = status;
    if (value("tenant")) filter.organizationId = { $in: await findTenants(ctx.db, value("tenant")) };
    const rows = await ctx.db.collection<ProcessingJobDoc>(VideoCollections.jobs).find(filter).sort({ _id: -1 }).limit(limit).toArray();
    return json({
      items: await describeJobs(ctx.db, rows),
      nextCursor: rows.length === limit ? rows[rows.length - 1]!._id.toHexString() : null,
    });
  });
}

/** Puts one failed job back in the queue. The worker removes what an earlier try left before it starts. */
export function retryJob(request: Request, jobIdParam: string): Promise<Response> {
  return withRequest(request, async (ctx) => {
    const actor = await requireSuperadmin(ctx);
    const jobs = ctx.db.collection<ProcessingJobDoc>(VideoCollections.jobs);
    const job = await jobs.findOne({ _id: requireObjectId(jobIdParam, "INVALID_JOB_ID") });
    if (!job) throw new HttpError(404, "Job not found", "JOB_NOT_FOUND");
    const [current] = await describeJobs(ctx.db, [job]);
    if (!current?.canRetry) throw new HttpError(409, current?.note || "Only a failed job can be tried again", "JOB_NOT_RETRYABLE");

    const queued = await requeueFailedJob(ctx.db, job, ctx.requestId);
    if (!queued) throw new HttpError(409, "This job has already changed. Search again.", "JOB_NOT_RETRYABLE");
    if (job.kind !== "direction-count") await resumePipeline(ctx.db, job.organizationId, job.videoFileId, job.pipelineVersion);
    await logAudit(ctx.db, {
      organizationId: job.organizationId,
      actor: { userId: actor.userId.toHexString(), type: "user" },
      action: "job.retry",
      resourceType: "processingJob",
      resourceId: job._id.toHexString(),
      before: { status: "failed" },
      after: { status: "queued" },
      metadata: requestMeta(ctx.request, ctx.requestId),
    });
    return json({ job: (await describeJobs(ctx.db, [queued]))[0] });
  });
}

export async function describeJobs(db: Db, rows: ProcessingJobDoc[]) {
  const now = new Date();
  const failed = rows.filter((job) => job.status === "failed");
  const [organizations, files, runs] = await Promise.all([
    db.collection<OrganizationDoc>("organizations").find({ _id: { $in: rows.map((job) => job.organizationId) } }).toArray(),
    Promise.all(failed.map((job) => findVideoFile(db, job.organizationId, job.videoFileId))),
    db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({
      organizationId: { $in: failed.map((job) => job.organizationId) }, videoFileId: { $in: failed.map((job) => job.videoFileId) },
    }).project<Run>({ organizationId: 1, videoFileId: 1, segmentIndex: 1, kind: 1, createdAt: 1 }).toArray(),
  ]);
  return rows.map((job) => {
    const organization = organizations.find((org) => org._id.equals(job.organizationId));
    const file = files.find((item) => item?._id.equals(job.videoFileId));
    const blocker = job.status === "failed" ? whyNotRetry(job, organization, file, runs) : "";
    return {
      id: job._id.toHexString(),
      kind: job.kind ?? "video",
      status: job.status,
      videoId: job.videoFileId.toHexString(),
      organizationId: job.organizationId.toHexString(),
      organization: organization?.name ?? null,
      createdAt: iso(job.createdAt),
      startedAt: job.startedAt ? iso(job.startedAt) : null,
      completedAt: job.completedAt ? iso(job.completedAt) : null,
      starts: job.attempt,
      error: job.error ? withoutSecrets(job.error) : null,
      canRetry: job.status === "failed" && !blocker,
      note: jobIsStalled(job, now) ? "Its worker stopped responding. It starts again by itself, three times at most." : blocker,
    };
  });
}

function whyNotRetry(job: ProcessingJobDoc, organization: OrganizationDoc | undefined, file: VideoFileDoc | null | undefined, runs: Run[]): string {
  if (organization?.status !== "active") return "Activate this tenant before trying again.";
  if (!file || file.status === "deleted") return "The recording was deleted.";
  if (file.status === "unsupported") return "The recording is in a format that cannot be processed.";
  // The first run to finish is the one shown, so an old run could take the place of a newer one.
  const replaced = runs.some((run) => run.organizationId.equals(job.organizationId) && run.videoFileId.equals(job.videoFileId)
    && run.segmentIndex === job.segmentIndex && (run.kind ?? "video") === (job.kind ?? "video") && run.createdAt > job.createdAt);
  return replaced ? "A newer run replaced this one." : "";
}
