import type { Db } from "mongodb";

/** MongoDB removes each assumed role once its hour is over. The app also checks the time itself. */
export async function assumedRoles(db: Db): Promise<void> {
  await db.collection("assumedRoles").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}
