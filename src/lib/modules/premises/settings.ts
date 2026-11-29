import { HttpError } from "@/lib/errors";
import type { OrganizationDoc } from "@/lib/types";
import { isRecord } from "@/lib/validate";
import { boundedString, requireTimezone } from "@/lib/modules/premises/shared";

type Settings = OrganizationDoc["settings"];

export function applyOrganizationSettings(current: Settings, value: unknown): Settings {
  if (!isRecord(value)) throw new HttpError(400, "settings must be an object", "VALIDATION_ERROR");
  const next: Settings = { ...current };
  if (value.region !== undefined) {
    if (value.region === null || value.region === "") next.region = "";
    else next.region = boundedString(value.region, "region", 80);
  }
  if (value.timezone !== undefined) next.timezone = requireTimezone(value.timezone);
  if (value.biometricProcessing !== undefined) {
    if (typeof value.biometricProcessing !== "boolean") {
      throw new HttpError(400, "biometricProcessing must be a boolean", "VALIDATION_ERROR");
    }
    next.biometricProcessing = value.biometricProcessing;
  }
  if (value.detectionConfidence !== undefined) {
    next.detectionConfidence = value.detectionConfidence === null ? null : unitInterval(value.detectionConfidence);
  }
  if (value.samplingFps !== undefined) next.samplingFps = value.samplingFps === null ? null : positiveFps(value.samplingFps);
  if (value.retention !== undefined) next.retention = parseRetention(value.retention);
  return next;
}

function unitInterval(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new HttpError(400, "detectionConfidence must be a number from 0 to 1", "VALIDATION_ERROR");
  }
  return value;
}

function positiveFps(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 30) {
    throw new HttpError(400, "samplingFps must be a number from above 0 through 30", "VALIDATION_ERROR");
  }
  return value;
}

function parseRetention(value: unknown): NonNullable<Settings["retention"]> {
  if (!isRecord(value)) throw new HttpError(400, "retention must be an object", "VALIDATION_ERROR");
  return {
    videoDays: days(value.videoDays, "videoDays"),
    faceImageDays: days(value.faceImageDays, "faceImageDays"),
    embeddingDays: days(value.embeddingDays, "embeddingDays"),
    eventDays: value.eventDays === undefined ? null : days(value.eventDays, "eventDays"),
  };
}

function days(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 3650) {
    throw new HttpError(400, `${field} must be a whole number of days from 0 to 3650, or null`, "VALIDATION_ERROR");
  }
  return value;
}
