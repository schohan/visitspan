import type { Db } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";

export async function ensureVideoProcessingIndexes(db: Db): Promise<void> {
  await db.collection(VideoCollections.files).createIndex(
    { organizationId: 1, cameraId: 1, checksumSha256: 1 },
    { unique: true },
  );
  const jobIndexes = await listIndexes(db, VideoCollections.jobs);
  const legacy = jobIndexes.find((index) => index.name === "organizationId_1_videoFileId_1_pipelineVersion_1_segmentIndex_1");
  if (legacy) await db.collection(VideoCollections.jobs).dropIndex("organizationId_1_videoFileId_1_pipelineVersion_1_segmentIndex_1");
  await db.collection(VideoCollections.jobs).createIndex(
    { organizationId: 1, videoFileId: 1, pipelineVersion: 1, segmentIndex: 1, kind: 1 },
    { unique: true, name: "job_identity" },
  );
  await db.collection(VideoCollections.jobs).createIndex({ status: 1, createdAt: 1 });
  await db.collection(VideoCollections.frames).createIndex(
    { processingJobId: 1, sequence: 1 },
    { unique: true },
  );
  await db.collection(VideoCollections.tracks).createIndex(
    { processingJobId: 1, trackKey: 1 },
    { unique: true },
  );
  await db.collection(VideoCollections.crossings).createIndex(
    { processingJobId: 1, trackKey: 1, sourceTimestamp: 1, direction: 1 },
    { unique: true },
  );
  await db.collection(VideoCollections.events).createIndex(
    { processingJobId: 1, trackKey: 1, eventType: 1, sourceTimestamp: 1 },
    { unique: true },
  );
  await db.collection(VideoCollections.events).createIndex({ organizationId: 1, videoFileId: 1, pipelineVersion: 1 });
  await db.collection(VideoCollections.findings).createIndex({ organizationId: 1, processingJobId: 1 });
  await db.collection(VideoCollections.visits).createIndex({
    organizationId: 1,
    locationId: 1,
    processingJobId: 1,
    entryTimestamp: 1,
  });
}

export async function ensureDiagnosticIndexes(db: Db): Promise<void> {
  const scope = { organizationId: 1, videoFileId: 1, processingJobId: 1, attempt: 1 } as const;
  await db.collection(VideoCollections.diagnostics).createIndex({ ...scope, time: 1 });
  await db.collection(VideoCollections.diagnostics).createIndex({ ...scope, sequence: 1 }, { unique: true });
}

async function listIndexes(db: Db, name: string): Promise<Array<{ name?: string }>> {
  try {
    return await db.collection(name).indexes();
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && (error as { code?: number }).code === 26) return [];
    throw error;
  }
}
