import type { Db } from "mongodb";

/** For the jobs page, newest first: one tenant, and one status. The last is for the health page's count of recent failures. */
export async function jobSearch(db: Db): Promise<void> {
  const jobs = db.collection("processingJobs");
  await jobs.createIndex({ organizationId: 1, _id: -1 });
  await jobs.createIndex({ status: 1, _id: -1 });
  await jobs.createIndex({ status: 1, completedAt: -1 });
}
