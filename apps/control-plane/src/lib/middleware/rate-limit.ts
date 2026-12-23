import { ObjectId } from "mongodb";
import { settings } from "@/lib/settings";

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
let nowFn = (): number => Date.now();

export function setRateLimitClock(fn: () => number): void {
  nowFn = fn;
}

export function resetRateLimiter(): void {
  buckets.clear();
  nowFn = () => Date.now();
}

export async function consume(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ ok: boolean; remaining: number; resetAt: number }> {
  const now = nowFn();
  const current = buckets.get(key);
  if (!current || now >= current.resetAt) {
    const resetAt = now + windowMs;
    buckets.set(key, { count: 1, resetAt });
    return { ok: true, remaining: Math.max(limit - 1, 0), resetAt };
  }
  if (current.count >= limit) {
    return { ok: false, remaining: 0, resetAt: current.resetAt };
  }
  current.count += 1;
  return { ok: true, remaining: Math.max(limit - current.count, 0), resetAt: current.resetAt };
}

export async function checkRateLimit(orgId: ObjectId, userId: ObjectId): Promise<{ ok: boolean }> {
  // The person first, so requests refused for one person never count against the others.
  const user = await checkUserRateLimit(userId);
  if (!user.ok) return user;
  return consume(`org:${orgId.toHexString()}`, settings.orgRateLimit, settings.rateWindowMs);
}

export async function checkUserRateLimit(userId: ObjectId): Promise<{ ok: boolean }> {
  const limit = settings.rateLimit;
  const windowMs = settings.rateWindowMs;
  return consume(`user:${userId.toHexString()}`, limit, windowMs);
}
