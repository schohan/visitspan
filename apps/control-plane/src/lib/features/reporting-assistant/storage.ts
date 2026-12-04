import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Db } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";

export async function ensureReportingIndexes(db: Db) {
  await Promise.all([
    db.collection("reportingConversations").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("reportingLinks").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("reportingLinks").createIndex({ account: 1, senderKey: 1 }, {
      unique: true, partialFilterExpression: { senderKey: { $type: "string" } },
    }),
    db.collection("reportingLinks").createIndex({ account: 1, codeDigest: 1 }, {
      unique: true, partialFilterExpression: { codeDigest: { $type: "string" } },
    }),
    db.collection("reportingInbox").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("reportingInbox").createIndex({ account: 1, state: 1, readyAt: 1, receivedAt: 1 }),
    db.collection("reportingInbox").createIndex({ account: 1, senderKey: 1, linkVersion: 1, receivedAt: -1 }),
    db.collection("reportingInbox").createIndex({ account: 1, outboundId: 1 }, {
      partialFilterExpression: { outboundId: { $type: "string" } },
    }),
    db.collection("reportingAudit").createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 }),
    db.collection(VideoCollections.visits).createIndex({ organizationId: 1, status: 1, exitTimestamp: 1 }),
    db.collection(VideoCollections.files).createIndex({ organizationId: 1, sourceStart: 1 }),
    db.collection(VideoCollections.crossings).createIndex({ organizationId: 1, processingJobId: 1 }),
  ]);
}

export type Sealed = { iv: string; tag: string; ciphertext: string };

export function sealText(key: Buffer, value: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
}

export function openText(key: Buffer, message: Sealed): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(message.iv, "base64"));
  decipher.setAuthTag(Buffer.from(message.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(message.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
