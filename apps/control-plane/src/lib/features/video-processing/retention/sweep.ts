import { unlink } from "node:fs/promises";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { resolveLocalPath } from "@/lib/load-env";
import { logAudit } from "@/lib/middleware/audit";
import { PremisesCollections, type CameraDoc, type FaceProfileDoc } from "@/lib/modules/premises/documents";
import type { OrganizationDoc } from "@/lib/types";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function sweepRetention(db: Db, now = new Date()): Promise<{ videos: number; frames: number; embeddings: number; events: number }> {
  const organizations = await db.collection<OrganizationDoc>("organizations").find({}).toArray();
  let videos = 0;
  let frames = 0;
  let embeddings = 0;
  let events = 0;
  for (const organization of organizations) {
    const retention = organization.settings.retention;
    if (!retention) continue;
    const cameras = await db.collection<CameraDoc>(PremisesCollections.cameras).find({ organizationId: organization._id }).toArray();
    const cameraDays = new Map(cameras.map((camera) => [camera._id.toHexString(), camera.retentionDays]));
    if (retention.videoDays !== null || cameras.some((camera) => camera.retentionDays !== null)) {
      const files = await db
        .collection<VideoFileDoc>(VideoCollections.files)
        .find({ organizationId: organization._id, status: { $ne: "deleted" } })
        .toArray();
      for (const file of files) {
        const days = cameraDays.get(file.cameraId.toHexString()) ?? retention.videoDays;
        if (days === null || days === undefined) continue;
        if (file.createdAt.getTime() + days * DAY_MS > now.getTime()) continue;
        await db.collection<VideoFileDoc>(VideoCollections.files).updateOne(
          { _id: file._id, organizationId: file.organizationId },
          { $set: { status: "deleted", deletedAt: now, storageKey: "", normalizedKey: null } },
        );
        frames += await removeDerivedMedia(db, file);
        for (const key of [file.storageKey, file.normalizedKey]) {
          if (key) await unlink(resolveLocalPath(key)).catch(() => undefined);
        }
        videos += 1;
        await audit(db, organization._id, "retention.video", "videoFile", file._id.toHexString(), now);
      }
    }
    if (retention.embeddingDays !== null || retention.faceImageDays !== null) {
      const profiles = await db.collection<FaceProfileDoc>(PremisesCollections.faces).find({ organizationId: organization._id }).toArray();
      for (const profile of profiles) {
        const age = now.getTime() - profile.createdAt.getTime();
        const set: Record<string, unknown> = {};
        if (retention.embeddingDays !== null && age > retention.embeddingDays * DAY_MS && profile.embeddingPresent) {
          set.embeddingPresent = false;
          set.usableForMatch = false;
          embeddings += 1;
        }
        if (retention.faceImageDays !== null && age > retention.faceImageDays * DAY_MS && profile.imageReference) {
          set.imageReference = null;
        }
        if (Object.keys(set).length > 0) {
          await db.collection(PremisesCollections.faces).updateOne({ _id: profile._id }, { $set: set });
        }
      }
      if (embeddings > 0) await audit(db, organization._id, "retention.embedding", "faceProfile", organization._id.toHexString(), now);
    }
    if (retention.eventDays !== null && retention.eventDays !== undefined) {
      const cutoff = new Date(now.getTime() - retention.eventDays * DAY_MS);
      const removed = await db.collection(VideoCollections.events).deleteMany({
        organizationId: organization._id,
        sourceTimestamp: { $lt: cutoff },
      });
      await db.collection(VideoCollections.visits).deleteMany({
        organizationId: organization._id,
        status: { $ne: "manually_corrected" },
        entryTimestamp: { $lt: cutoff },
      });
      events += removed.deletedCount;
      if (removed.deletedCount > 0) await audit(db, organization._id, "retention.event", "personEvent", organization._id.toHexString(), now);
    }
  }
  return { videos, frames, embeddings, events };
}

async function removeDerivedMedia(db: Db, file: VideoFileDoc): Promise<number> {
  await db.collection(VideoCollections.diagnostics).deleteMany({ organizationId: file.organizationId, videoFileId: file._id });
  const jobs = await db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({ videoFileId: file._id }).toArray();
  const jobIds = jobs.map((job) => job._id);
  if (jobIds.length === 0) return 0;
  const frames = await db
    .collection<{ imagePath?: string | null }>(VideoCollections.frames)
    .find({ processingJobId: { $in: jobIds } })
    .toArray();
  for (const frame of frames) {
    if (frame.imagePath) await unlink(resolveLocalPath(frame.imagePath)).catch(() => undefined);
  }
  await db.collection(VideoCollections.frames).deleteMany({ processingJobId: { $in: jobIds } });
  return frames.length;
}

async function audit(db: Db, organizationId: ObjectId, action: string, resourceType: string, resourceId: string, now: Date): Promise<void> {
  await logAudit(db, {
    organizationId,
    actor: { userId: "retention", type: "system" },
    action,
    resourceType,
    resourceId,
    before: null,
    after: { at: now.toISOString() },
    metadata: { ip: "", userAgent: "retention-sweep", correlationId: new ObjectId().toHexString() },
  });
}
