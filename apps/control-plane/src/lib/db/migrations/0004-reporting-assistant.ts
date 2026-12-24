import type { Db } from "mongodb";

export async function reportingAssistant(db: Db): Promise<void> {
  await db.collection("reportingConversations").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection("reportingLinks").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection("reportingLinks").createIndex({ account: 1, senderKey: 1 }, {
    unique: true, partialFilterExpression: { senderKey: { $type: "string" } },
  });
  await db.collection("reportingLinks").createIndex({ account: 1, codeDigest: 1 }, {
    unique: true, partialFilterExpression: { codeDigest: { $type: "string" } },
  });
  await db.collection("reportingInbox").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection("reportingInbox").createIndex({ account: 1, state: 1, readyAt: 1, receivedAt: 1 });
  await db.collection("reportingInbox").createIndex({ account: 1, senderKey: 1, linkVersion: 1, receivedAt: -1 });
  await db.collection("reportingInbox").createIndex({ account: 1, outboundId: 1 }, {
    partialFilterExpression: { outboundId: { $type: "string" } },
  });
  await db.collection("reportingAudit").createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });
  await db.collection("visits").createIndex({ organizationId: 1, status: 1, exitTimestamp: 1 });
  await db.collection("videoFiles").createIndex({ organizationId: 1, sourceStart: 1 });
  await db.collection("crossings").createIndex({ organizationId: 1, processingJobId: 1 });
}
