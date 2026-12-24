import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { json } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { openRanges, type OpeningHours, type Range } from "@/lib/features/reporting-assistant/time";
import { runTenant, withRequest } from "@/lib/middleware/tenant";
import { PremisesCollections, type CameraDoc, type LocationDoc } from "@/lib/modules/premises/documents";

/** The gaps that matter: while the place is closed, no footage is expected. */
export function openGaps(from: Date, until: Date, ranges: Range[], timezone: string, hours: OpeningHours): Range[] {
  return openRanges(from, until, timezone, hours).flatMap((open) =>
    recordingGaps(open.start < from ? from : open.start, open.end > until ? until : open.end, ranges));
}

export function recordingGaps(windowStart: Date, windowEnd: Date, ranges: Range[]): Range[] {
  if (!(windowEnd > windowStart)) return [];
  const sorted = ranges
    .map((range) => ({
      start: range.start < windowStart ? windowStart : range.start,
      end: range.end > windowEnd ? windowEnd : range.end,
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start.getTime() - right.start.getTime());
  const gaps: Range[] = [];
  let cursor = windowStart;
  for (const range of sorted) {
    if (range.start > cursor) gaps.push({ start: cursor, end: range.start });
    if (range.end > cursor) cursor = range.end;
  }
  if (cursor < windowEnd) gaps.push({ start: cursor, end: windowEnd });
  return gaps;
}

export async function buildCoverage(db: Db, organizationId: ObjectId, window: { from: Date | null; to: Date | null }) {
  const to = window.to ?? new Date();
  const from = window.from ?? new Date(to.getTime() - 24 * 60 * 60 * 1000);
  const [cameras, locations, files, jobs] = await Promise.all([
    db.collection<CameraDoc>(PremisesCollections.cameras).find({ organizationId }).limit(500).toArray(),
    db.collection<LocationDoc>(PremisesCollections.locations).find({ organizationId }).limit(200).toArray(),
    db.collection<VideoFileDoc>(VideoCollections.files).find({ organizationId }).limit(2000).toArray(),
    db.collection<ProcessingJobDoc>(VideoCollections.jobs).find({ organizationId }).limit(2000).toArray(),
  ]);
  const locationById = new Map(locations.map((location) => [location._id.toHexString(), location]));
  const camerasOut = cameras.map((camera) => {
    const location = locationById.get(camera.locationId.toHexString());
    const ownFiles = files.filter((file) => file.cameraId.equals(camera._id));
    const ownJobs = jobs.filter((job) => job.cameraId.equals(camera._id));
    const ready = ownFiles.filter((file) => (file.status ?? "ready") === "ready" && file.sourceEnd);
    const ranges = ready.map((file) => ({ start: file.sourceStart, end: file.sourceEnd as Date }));
    const gaps = camera.status === "active"
      ? openGaps(from, to, ranges, location?.timezone ?? "UTC", location?.configuration?.operatingHours) : [];
    const completed = ownJobs.filter((job) => job.status === "completed" && job.completedAt);
    const last = completed.sort((left, right) => (right.completedAt?.getTime() ?? 0) - (left.completedAt?.getTime() ?? 0))[0];
    return {
      cameraId: camera._id.toHexString(),
      name: camera.name,
      status: camera.status,
      locationId: camera.locationId.toHexString(),
      operatingHours: location?.configuration.operatingHours ?? null,
      files: ownFiles.length,
      uploaded: ownFiles.filter((file) => (file.status ?? "ready") !== "deleted").length,
      unsupported: ownFiles.filter((file) => file.status === "unsupported").length,
      processed: ownJobs.filter((job) => job.status === "completed").length,
      failed: ownJobs.filter((job) => job.status === "failed").length,
      backlog: ownJobs.filter((job) => job.status === "queued" || job.status === "running" || job.status === "blocked").length,
      lastSuccess: last?.completedAt?.toISOString() ?? null,
      ranges: ranges.map((range) => ({ start: range.start.toISOString(), end: range.end.toISOString() })),
      gaps: gaps.map((gap) => ({ start: gap.start.toISOString(), end: gap.end.toISOString() })),
    };
  });
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    complete: camerasOut.every((camera) => camera.status !== "active" || camera.gaps.length === 0),
    cameras: camerasOut,
  };
}

export function coverage(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "analytics.view", async (tenant) => {
      const url = new URL(request.url);
      const from = dateOrNull(url.searchParams.get("from"));
      const to = dateOrNull(url.searchParams.get("to"));
      return json(await buildCoverage(tenant.db, tenant.orgId, { from, to }));
    }),
  );
}

function dateOrNull(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
