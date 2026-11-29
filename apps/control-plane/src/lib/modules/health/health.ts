import { getMongoDb } from "@/lib/db-config";
import { json, safeErrorMessage } from "@/lib/errors";
import { logError } from "@/lib/log";

export async function healthResponse(): Promise<Response> {
  try {
    const db = await getMongoDb();
    await db.command({ ping: 1 });
    return json({ ok: true });
  } catch (error) {
    const detail = safeErrorMessage(error);
    logError({ code: "DB_UNAVAILABLE", msg: detail });
    return json({ ok: false, error: "Database unavailable", detail, code: "DB_UNAVAILABLE" }, 503);
  }
}
