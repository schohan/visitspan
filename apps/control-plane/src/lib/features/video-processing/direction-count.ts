import type { Db } from "mongodb";
import { HttpError } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { createProcessingJob, type ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";

export const DOOR_COUNT_VERSION = "door-camera-v4";

export function isDoorCountVersion(version: string): boolean {
  return version === DOOR_COUNT_VERSION || version.startsWith(`${DOOR_COUNT_VERSION}-`);
}

export async function queueDirectionCount(db: Db, file: VideoFileDoc, refresh = false, requestId?: string): Promise<ProcessingJobDoc> {
  if (!file.durationSeconds || file.durationSeconds <= 0) {
    throw new HttpError(422, "The recording must have a known duration", "VIDEO_UNSUPPORTED");
  }
  const jobs = db.collection<ProcessingJobDoc>(VideoCollections.jobs);
  const latest = await jobs.findOne({
    organizationId: file.organizationId, videoFileId: file._id, kind: "direction-count",
  }, { sort: { createdAt: -1, _id: -1 } });
  if (latest?.status === "queued" || latest?.status === "running") return latest;
  const current = latest && isDoorCountVersion(latest.pipelineVersion) ? latest : null;
  const needsNewRun = !current || (refresh && current.status === "completed");
  const job = needsNewRun ? (await createProcessingJob(db, {
    organizationId: file.organizationId,
    videoFileId: file._id,
    pipelineVersion: current ? `${DOOR_COUNT_VERSION}-${current._id}` : DOOR_COUNT_VERSION,
    samplingFps: 8,
    kind: "direction-count",
    emitEvents: false,
    requestId,
  })).job : current;
  if (job.status !== "failed") return job;
  await jobs.updateOne(
    { _id: job._id, organizationId: file.organizationId, status: "failed" },
    {
      $set: { status: "queued", error: null, startedAt: null, completedAt: null, result: null, claims: 0, ...(requestId ? { requestId } : {}) },
      $unset: { diagnosticsStage: "" },
    },
  );
  return (await jobs.findOne({ _id: job._id, organizationId: file.organizationId })) ?? job;
}
