import { bootOnce } from "@/lib/boot";
import { getMongoDb } from "@/lib/db-config";
import { json, safeErrorMessage } from "@/lib/errors";
import { logError } from "@/lib/log";

/** The process is running. Says nothing about the database. */
export function aliveResponse(): Response {
  return json({ ok: true });
}

/** The app can do its work: the database answers and has every migration. */
export async function readyResponse(): Promise<Response> {
  try {
    await bootOnce();
    await (await getMongoDb()).command({ ping: 1 });
    return json({ ok: true });
  } catch (error) {
    logError({ code: "NOT_READY", msg: safeErrorMessage(error) });
    return json({ ok: false, error: "Not ready", code: "NOT_READY" }, 503);
  }
}
