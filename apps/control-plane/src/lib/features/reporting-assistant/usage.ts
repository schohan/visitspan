import type { Db } from "mongodb";
import { isDuplicateKey } from "@/lib/features/video-processing/collections";
import { logError } from "@/lib/log";
import { settings } from "@/lib/settings";

type AiUsage = { _id: string; requests: number };

/**
 * Takes one request from this month's allowance (UTC). False when it is used up.
 * The count is for the whole server, because one AI account pays for it all.
 */
export async function reserveAiRequest(db: Db, now = new Date()): Promise<boolean> {
  const month = now.toISOString().slice(0, 7);
  const limit = settings.aiMonthlyRequests;
  const usage = db.collection<AiUsage>("aiUsage");
  // Two servers or requests can create the month at once, so the loser tries again.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const taken = await usage.updateOne({ _id: month, requests: { $lt: limit } }, { $inc: { requests: 1 } });
    if (taken.modifiedCount) return true;
    try {
      await usage.insertOne({ _id: month, requests: 1 });
      return true;
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const current = await usage.findOne({ _id: month });
      if (current && current.requests >= limit) {
        logError({ msg: "AI request limit reached. Questions use the built-in interpreter until next month.", month, limit });
        return false;
      }
    }
  }
  return false;
}
