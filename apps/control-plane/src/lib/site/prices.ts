import type { Db } from "mongodb";
import { getMongoDb } from "@/lib/db-config";
import { safeErrorMessage } from "@/lib/errors";
import { logError } from "@/lib/log";
import { loadPublicSite } from "./config";
import type { PlansConfig } from "./types";
import { parsePlansConfig } from "./validate";

/** Where a superadmin's prices are kept, in systemConfig. */
export const PRICING_KEY = { key: "pricing", scope: "global", scopeId: null };

/** The plans and prices in use: what a superadmin saved, or the samples in plans.json until then. */
export async function currentPlans(db: Db): Promise<PlansConfig | null> {
  const row = await db.collection("systemConfig").findOne(PRICING_KEY);
  if (!row) return loadPublicSite()?.plans ?? null;
  const { value, issues } = parsePlansConfig(row.value);
  if (!value) logError({ msg: "stored pricing invalid", path: issues[0]?.path, first: issues[0]?.message });
  return value;
}

/** For public pages. Null when prices cannot be read, so a page never shows the wrong ones. */
export async function publicPlans(): Promise<PlansConfig | null> {
  try {
    return await currentPlans(await getMongoDb());
  } catch (error) {
    logError({ msg: safeErrorMessage(error), code: "PRICING_UNAVAILABLE" });
    return null;
  }
}
