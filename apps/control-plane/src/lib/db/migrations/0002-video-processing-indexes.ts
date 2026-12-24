import type { Db } from "mongodb";

const OLD_JOB_INDEX = "organizationId_1_videoFileId_1_pipelineVersion_1_segmentIndex_1";

export async function videoProcessingIndexes(db: Db): Promise<void> {
  await db.collection("videoFiles").createIndex({ organizationId: 1, cameraId: 1, checksumSha256: 1 }, { unique: true });

  const jobs = db.collection("processingJobs");
  // The collection is created here, so listing its indexes never fails on a new database.
  await jobs.createIndex({ status: 1, createdAt: 1 });
  if (await jobs.indexExists(OLD_JOB_INDEX)) await jobs.dropIndex(OLD_JOB_INDEX);
  await jobs.createIndex(
    { organizationId: 1, videoFileId: 1, pipelineVersion: 1, segmentIndex: 1, kind: 1 },
    { unique: true, name: "job_identity" },
  );

  await db.collection("frameIndex").createIndex({ processingJobId: 1, sequence: 1 }, { unique: true });
  await db.collection("tracks").createIndex({ processingJobId: 1, trackKey: 1 }, { unique: true });
  await db.collection("crossings").createIndex({ processingJobId: 1, trackKey: 1, sourceTimestamp: 1, direction: 1 }, { unique: true });
  await db.collection("personEvents").createIndex({ processingJobId: 1, trackKey: 1, eventType: 1, sourceTimestamp: 1 }, { unique: true });
  await db.collection("personEvents").createIndex({ organizationId: 1, videoFileId: 1, pipelineVersion: 1 });
  await db.collection("reviewFindings").createIndex({ organizationId: 1, processingJobId: 1 });
  await db.collection("visits").createIndex({ organizationId: 1, locationId: 1, processingJobId: 1, entryTimestamp: 1 });
}
