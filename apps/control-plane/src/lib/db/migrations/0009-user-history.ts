import type { Db } from "mongodb";

/** For the user page: sign-ins, kept for 90 days, and the audit entries about or by one person. */
export async function userHistory(db: Db): Promise<void> {
  await db.collection("signIns").createIndex({ authUserId: 1, at: -1 });
  await db.collection("signIns").createIndex({ at: 1 }, { expireAfterSeconds: 90 * 86_400 });
  await db.collection("auditLogs").createIndex({ "actor.userId": 1, timestamp: -1 });
  await db.collection("auditLogs").createIndex({ resourceId: 1, timestamp: -1 });
}
