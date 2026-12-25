import path from "node:path";
import type { Db } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { discoverRecordings, sourceStartFromNvrName } from "@/lib/features/video-processing/ingestion/discover";
import { queueVideoJobs } from "@/lib/features/video-processing/intake";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import { registerVideoFile, type VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import type { CameraDoc, LocationDoc, PipelineDoc } from "@/lib/modules/premises/documents";
import type { OrganizationDoc } from "@/lib/types";

export type VideoSourceKind = "upload" | "folder" | "nvr";

export async function ingestRecordings(
  db: Db,
  input: {
    source: Exclude<VideoSourceKind, "upload">;
    root: string;
    waitMs?: number;
    organization: OrganizationDoc;
    camera: CameraDoc;
    location: LocationDoc;
    pipeline: PipelineDoc | null;
  },
): Promise<{ files: VideoFileDoc[]; jobs: ProcessingJobDoc[]; skipped: string[] }> {
  const discovered = await discoverRecordings(input.root, input.waitMs ?? 250);
  const files: VideoFileDoc[] = [];
  const jobs: ProcessingJobDoc[] = [];
  const skipped: string[] = [];
  for (const recording of discovered) {
    if (!recording.complete) {
      skipped.push(recording.path);
      continue;
    }
    const namedStart = input.source === "nvr" ? sourceStartFromNvrName(recording.name) : null;
    try {
      const registered = await registerVideoFile(db, {
        organizationId: input.organization._id,
        locationId: input.camera.locationId,
        cameraId: input.camera._id,
        path: recording.path,
        sourceStart: namedStart ?? undefined,
        startFrom: "name",
      });
      const file = await rememberName(db, registered.file, recording.name);
      files.push(file);
      if (file.status === "deleted") continue;
      const queued = await queueVideoJobs(db, {
        organization: input.organization,
        camera: input.camera,
        location: input.location,
        file,
        pipeline: input.pipeline,
      });
      jobs.push(...queued);
    } catch {
      skipped.push(recording.path);
    }
  }
  return { files, jobs, skipped };
}

async function rememberName(db: Db, file: VideoFileDoc, filename: string): Promise<VideoFileDoc> {
  if (file.originalName) return file;
  const originalName = path.basename(filename).replace(/[\u0000-\u001f]/g, "").slice(0, 180) || "recording.mp4";
  await db.collection<VideoFileDoc>(VideoCollections.files).updateOne({ _id: file._id }, { $set: { originalName } });
  return { ...file, originalName };
}
