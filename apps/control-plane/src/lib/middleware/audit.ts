import type { Db } from "mongodb";
import { tagLog } from "@/lib/log";
import type { AuditDoc } from "@/lib/types";

export async function logAudit(db: Db, entry: Omit<AuditDoc, "timestamp">): Promise<void> {
  const doc: AuditDoc = { ...entry, timestamp: new Date() };
  // A superadmin's change to a tenant is found under that tenant too.
  if (entry.organizationId) tagLog({ organizationId: entry.organizationId.toHexString() });
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await db.collection<AuditDoc>("auditLogs").insertOne(doc);
      return;
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

export function requestMeta(request: Request, requestId: string): AuditDoc["metadata"] {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  return {
    ip: forwarded.split(",")[0]?.trim() ?? "",
    userAgent: request.headers.get("user-agent") ?? "",
    correlationId: requestId,
  };
}
