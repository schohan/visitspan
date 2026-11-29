import type { ObjectId } from "mongodb";
import { HttpError } from "@/lib/errors";
import { isRecord, parseObjectId, readJson } from "@/lib/validate";

export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const body = await readJson(request);
  if (!isRecord(body)) throw new HttpError(400, "Invalid body", "VALIDATION_ERROR");
  return body;
}

export function isDuplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: number }).code === 11000;
}

export function optionalQueryId(url: URL, key: string): ObjectId | null {
  const raw = url.searchParams.get(key);
  if (!raw) return null;
  const id = parseObjectId(raw);
  if (!id) throw new HttpError(400, `Invalid ${key}`, "VALIDATION_ERROR");
  return id;
}

export function optionalQueryDate(url: URL, key: string): Date | null {
  const raw = url.searchParams.get(key);
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `Invalid ${key}`, "VALIDATION_ERROR");
  return date;
}

export function boundedString(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `${field} is required`, "VALIDATION_ERROR");
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, `${field} is too long`, "VALIDATION_ERROR");
  return trimmed;
}

export function optionalBounded(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null || value === "") return null;
  return boundedString(value, field, max);
}

export function oneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new HttpError(400, `${field} must be one of ${allowed.join(", ")}`, "VALIDATION_ERROR");
  }
  return value as T;
}

export function requireTimezone(value: unknown): string {
  const zone = boundedString(value, "timezone", 80);
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date());
  } catch {
    throw new HttpError(400, "timezone is invalid", "VALIDATION_ERROR");
  }
  return zone;
}

export function clockMinutes(value: string): number {
  const [hour, minute] = value.split(":");
  return Number(hour) * 60 + Number(minute);
}

export function minutesInZone(date: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

export function withinHours(now: Date, timeZone: string, start: string, end: string): boolean | null {
  const minute = minutesInZone(now, timeZone);
  if (minute === null) return null;
  const startMinute = clockMinutes(start);
  const endMinute = clockMinutes(end);
  if (startMinute === endMinute) return true;
  if (startMinute < endMinute) return minute >= startMinute && minute < endMinute;
  return minute >= startMinute || minute < endMinute;
}
