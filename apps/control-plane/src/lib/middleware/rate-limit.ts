import { ObjectId } from "mongodb";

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
  const limit = positiveInt(process.env.RATE_LIMIT_PER_WINDOW, 60);
  const windowMs = positiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
  const org = await consume(`org:${orgId.toHexString()}`, limit, windowMs);
  if (!org.ok) return org;
  return consume(`user:${userId.toHexString()}`, limit, windowMs);
}

export async function checkUserRateLimit(userId: ObjectId): Promise<{ ok: boolean }> {
  const limit = positiveInt(process.env.RATE_LIMIT_PER_WINDOW, 60);
  const windowMs = positiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
  return consume(`user:${userId.toHexString()}`, limit, windowMs);
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.floor(parsed);
}
