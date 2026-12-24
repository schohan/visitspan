import type { Db } from "mongodb";

/** Older audit rows kept the invitation link, which lets anyone holding it join. */
export async function removeAuditInviteLinks(db: Db): Promise<void> {
  await db.collection("auditLogs").updateMany({ "after.acceptPath": { $exists: true } }, { $unset: { "after.acceptPath": "" } });
}
