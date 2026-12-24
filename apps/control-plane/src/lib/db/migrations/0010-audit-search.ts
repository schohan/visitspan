import type { Db } from "mongodb";

/**
 * For the audit page, newest first: everything, and one action. Searches by tenant use the index
 * from 0001, and searches by person use those from 0009.
 */
export async function auditSearch(db: Db): Promise<void> {
  await db.collection("auditLogs").createIndex({ timestamp: -1, _id: -1 });
  await db.collection("auditLogs").createIndex({ action: 1, timestamp: -1, _id: -1 });
}
