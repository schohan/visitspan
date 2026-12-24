import { ObjectId } from "mongodb";
import { HttpError } from "@/lib/errors";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export function parseObjectId(value: string): ObjectId | null {
  if (!/^[a-f0-9]{24}$/i.test(value)) return null;
  return new ObjectId(value);
}

export function requireObjectId(value: string, code = "INVALID_ORG_ID"): ObjectId {
  const id = parseObjectId(value);
  if (!id) throw new HttpError(400, "Invalid id", code);
  return id;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `${field} is required`, "VALIDATION_ERROR");
  }
  return value.trim();
}

export function requireName(value: unknown, field = "name"): string {
  const name = requireString(value, field);
  if (name.length > 80) throw new HttpError(400, `${field} is too long`, "VALIDATION_ERROR");
  return name;
}

export function requireSlug(value: unknown): string {
  const slug = requireString(value, "slug").toLowerCase();
  if (!SLUG.test(slug)) throw new HttpError(400, "slug must use lowercase letters, numbers, and hyphens", "VALIDATION_ERROR");
  return slug;
}

export function requireEmail(value: unknown): string {
  const email = requireString(value, "email").toLowerCase();
  if (!EMAIL.test(email)) throw new HttpError(400, "email is invalid", "VALIDATION_ERROR");
  return email;
}

export function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** A case-insensitive match for what someone typed, taken literally. */
export function searchPattern(value: string | null): RegExp | null {
  const text = (value ?? "").trim().slice(0, 100);
  return text ? new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
}

export function pageArgs(url: URL): { limit: number; cursor: ObjectId | null } {
  const rawLimit = Number(url.searchParams.get("limit") ?? 20);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 50) : 20;
  const cursorRaw = url.searchParams.get("cursor");
  return { limit, cursor: cursorRaw ? parseObjectId(cursorRaw) : null };
}
