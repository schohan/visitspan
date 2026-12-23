import { rm } from "node:fs/promises";
import path from "node:path";
import type { Db } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { resolveLocalPath } from "@/lib/load-env";
import { settings } from "@/lib/settings";

/**
 * Removes a recording and what was made from it. Safe to run again after a
 * failure: the stored paths are cleared last, once the files are gone.
 *
 * `keepCounts` is for retention. The footage, images and movement paths go;
 * crossings, events and visits stay until the organization's event limit.
 */
export async function removeRecording(db: Db, file: VideoFileDoc, now: Date, options: { keepCounts: boolean }): Promise<{ frames: number }> {
  const files = db.collection<VideoFileDoc>(VideoCollections.files);
  const jobs = db.collection<ProcessingJobDoc>(VideoCollections.jobs);
  const scope = { organizationId: file.organizationId, videoFileId: file._id };
  await files.updateOne({ _id: file._id, organizationId: file.organizationId }, { $set: { status: "deleted", deletedAt: file.deletedAt ?? now } });

  const jobIds = (await jobs.find(scope, { projection: { _id: 1 } }).toArray()).map((job) => job._id);
  const ofJobs = { organizationId: file.organizationId, processingJobId: { $in: jobIds } };
  const frames = await db.collection<{ imagePath?: string | null }>(VideoCollections.frames).find(ofJobs).toArray();
  for (const frame of frames) if (frame.imagePath) await rm(resolveLocalPath(frame.imagePath), { force: true });
  const artifacts = resolveLocalPath(settings.videoArtifactDir);
  for (const id of jobIds) await rm(path.join(artifacts, id.toHexString()), { recursive: true, force: true });

  const derived: string[] = [VideoCollections.frames, VideoCollections.tracks];
  if (!options.keepCounts) derived.push(VideoCollections.crossings, VideoCollections.events, VideoCollections.visits, VideoCollections.findings);
  // A worker still on this recording loses its job here, so it writes nothing more.
  await jobs.deleteMany(options.keepCounts ? { ...scope, status: { $ne: "completed" } } : scope);
  for (const name of derived) await db.collection(name).deleteMany(ofJobs);
  await db.collection(VideoCollections.diagnostics).deleteMany(scope);

  for (const key of [file.storageKey, file.normalizedKey]) if (key) await rm(resolveLocalPath(key), { force: true });
  await files.updateOne({ _id: file._id, organizationId: file.organizationId }, { $set: { storageKey: "", normalizedKey: null } });
  return { frames: frames.length };
}
