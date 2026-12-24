import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { isDuplicateKey, VideoCollections } from "@/lib/features/video-processing/collections";
import { removeStaleUploads } from "@/lib/features/video-processing/receive";
import { removeRecording } from "@/lib/features/video-processing/video-file/remove";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { logInfo } from "@/lib/log";
import { logAudit } from "@/lib/middleware/audit";
import { PremisesCollections, type CameraDoc, type FaceProfileDoc } from "@/lib/modules/premises/documents";
import type { OrganizationDoc } from "@/lib/types";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const NO_LIMITS = { videoDays: null, faceImageDays: null, embeddingDays: null, eventDays: null };

/** `dueAt` is also pushed back by a try that fails. `ranAt` is only the last that finished. */
export type RetentionSchedule = { _id: string; dueAt: Date; ranAt?: Date };

/**
 * Runs the sweep at most once a day across every server. One document is both
 * the schedule and the lock. A sweep that fails is tried again an hour later.
 */
export async function runDailyRetention(db: Db, now = new Date()): Promise<boolean> {
  const schedule = db.collection<RetentionSchedule>("maintenance");
  try {
    await schedule.updateOne(
      { _id: "retention", dueAt: { $lte: now } },
      { $set: { dueAt: new Date(now.getTime() + HOUR_MS) } },
      { upsert: true },
    );
  } catch (error) {
    if (isDuplicateKey(error)) return false; // Not due, or another server has it.
    throw error;
  }
  const swept = await sweepRetention(db, now);
  const uploads = await removeStaleUploads(now);
  await schedule.updateOne({ _id: "retention" }, { $set: { dueAt: new Date(now.getTime() + DAY_MS), ranAt: now } });
  logInfo({ msg: "retention finished", ...swept, uploads });
  return true;
}

export async function sweepRetention(db: Db, now = new Date()): Promise<{ videos: number; frames: number; embeddings: number; events: number }> {
  const organizations = await db.collection<OrganizationDoc>("organizations").find({}).toArray();
  let videos = 0;
  let frames = 0;
  let embeddings = 0;
  let events = 0;
  for (const organization of organizations) {
    const retention = organization.settings.retention ?? NO_LIMITS;
    // Finish a removal that stopped partway. The footage may still be on disk.
    const unfinished = await db.collection<VideoFileDoc>(VideoCollections.files)
      .find({ organizationId: organization._id, status: "deleted", storageKey: { $nin: ["", null as unknown as string] } })
      .toArray();
    for (const file of unfinished) await removeRecording(db, file, now, { keepCounts: true });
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
        frames += (await removeRecording(db, file, now, { keepCounts: true })).frames;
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
      await db.collection(VideoCollections.crossings).deleteMany({
        organizationId: organization._id,
        sourceTimestamp: { $lt: cutoff },
      });
      events += removed.deletedCount;
      if (removed.deletedCount > 0) await audit(db, organization._id, "retention.event", "personEvent", organization._id.toHexString(), now);
    }
  }
  return { videos, frames, embeddings, events };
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
