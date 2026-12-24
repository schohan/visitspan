import type { Db } from "mongodb";

export async function diagnosticIndexes(db: Db): Promise<void> {
  const scope = { organizationId: 1, videoFileId: 1, processingJobId: 1, attempt: 1 } as const;
  await db.collection("videoDiagnosticFrames").createIndex({ ...scope, time: 1 });
  await db.collection("videoDiagnosticFrames").createIndex({ ...scope, sequence: 1 }, { unique: true });
}
