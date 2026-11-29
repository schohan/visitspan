import type { ObjectId } from "mongodb";
import { HttpError, json } from "@/lib/errors";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { PersonEventDoc } from "@/lib/features/video-processing/person-event/events";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import { reviewFindings, type ReviewFindingKind } from "@/lib/features/video-processing/review/findings";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import type { VisitDoc } from "@/lib/features/video-processing/visit/correlate";
import { runTenant, withRequest } from "@/lib/middleware/tenant";
import { publicEvent, publicVisit, type StoredEvent, type StoredVisit } from "@/lib/modules/premises/documents";
import { requireObjectId } from "@/lib/validate";

type FindingDoc = {
  _id: ObjectId;
  kind: ReviewFindingKind;
  reason: string;
  visitId: ObjectId | null;
  eventId: ObjectId | null;
};

type ProcessingState = "none" | "running" | "failed" | "ready";

export function videoResults(request: Request, orgId: string, videoId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "event.view", async (tenant) => {
      const id = requireObjectId(videoId, "INVALID_VIDEO_ID");
      const file = await tenant.db.collection<VideoFileDoc>(VideoCollections.files).findOne({
        _id: id,
        organizationId: tenant.orgId,
      });
      if (!file || file.status === "deleted") throw new HttpError(404, "Recording not found", "VIDEO_NOT_FOUND");
      const jobs = await tenant.db
        .collection<ProcessingJobDoc>(VideoCollections.jobs)
        .find({ organizationId: tenant.orgId, videoFileId: id, kind: { $ne: "direction-count" } })
        .toArray();
      const chosen = chooseVersion(jobs);
      const versionJobs = chosen?.jobs ?? [];
      const events = await loadEvents(tenant.db, tenant.orgId, id, chosen?.version ?? null, versionJobs);
      const visits = await loadVisits(tenant.db, tenant.orgId, versionJobs, events);
      const findings = await loadFindings(tenant.db, tenant.orgId, versionJobs, visits, events);
      const counts = tally(versionJobs);
      const failed = versionJobs.find((job) => job.status === "failed");
      return json({
        recording: {
          id: file._id.toHexString(),
          originalName: file.originalName ?? null,
          cameraId: file.cameraId.toHexString(),
          status: file.status ?? "ready",
          pipelineVersion: chosen?.version ?? null,
          processingStatus: chosen ? processingStatus(versionJobs) : "none",
          rerun: chosen?.rerun ?? null,
          error: failed?.error ?? null,
        },
        summary: {
          frames: counts.frames,
          tracks: counts.tracks,
          crossings: counts.crossings,
          events: events.length,
          visits: visits.length,
          findings: findings.length,
        },
        events: events.map((event) => publicEvent(event as StoredEvent)),
        visits: visits.map((visit) => publicVisit(visit as StoredVisit)),
        findings,
      });
    }),
  );
}

async function loadEvents(
  db: import("mongodb").Db,
  organizationId: ObjectId,
  videoFileId: ObjectId,
  pipelineVersion: string | null,
  jobs: ProcessingJobDoc[],
): Promise<PersonEventDoc[]> {
  if (!pipelineVersion) return [];
  const consolidate = jobs.find((job) => job.kind === "consolidate");
  const filter = consolidate
    ? { organizationId, processingJobId: consolidate._id }
    : { organizationId, videoFileId, pipelineVersion };
  return db.collection<PersonEventDoc>(VideoCollections.events).find(filter).sort({ sourceTimestamp: 1 }).limit(200).toArray();
}

async function loadVisits(
  db: import("mongodb").Db,
  organizationId: ObjectId,
  jobs: ProcessingJobDoc[],
  events: PersonEventDoc[],
): Promise<VisitDoc[]> {
  const correlate = jobs.find((job) => job.kind === "correlate");
  const eventIds = events.map((event) => event._id);
  const clauses: Record<string, unknown>[] = [];
  if (correlate) clauses.push({ processingJobId: correlate._id });
  if (eventIds.length > 0) {
    clauses.push({ entryEventId: { $in: eventIds } });
    clauses.push({ exitEventId: { $in: eventIds } });
  }
  if (clauses.length === 0) return [];
  const rows = await db
    .collection<VisitDoc>(VideoCollections.visits)
    .find({ organizationId, $or: clauses })
    .sort({ entryTimestamp: 1 })
    .limit(200)
    .toArray();
  const unique = new Map<string, VisitDoc>();
  for (const visit of rows) unique.set(visit._id.toHexString(), visit);
  return [...unique.values()];
}

async function loadFindings(
  db: import("mongodb").Db,
  organizationId: ObjectId,
  jobs: ProcessingJobDoc[],
  visits: VisitDoc[],
  events: PersonEventDoc[],
): Promise<Array<{ id: string; kind: ReviewFindingKind; reason: string; visitId: string | null; eventId: string | null }>> {
  const review = jobs.find((job) => job.kind === "review");
  if (review?.status === "completed") {
    const stored = await db
      .collection<FindingDoc>(VideoCollections.findings)
      .find({ organizationId, processingJobId: review._id })
      .limit(200)
      .toArray();
    return stored.map((finding) => ({
      id: finding._id.toHexString(),
      kind: finding.kind,
      reason: finding.reason,
      visitId: hex(finding.visitId),
      eventId: hex(finding.eventId),
    }));
  }
  return reviewFindings(visits, events).map((finding, index) => ({
    id: `derived-${index}-${finding.visitId ?? finding.eventId ?? "item"}`,
    kind: finding.kind,
    reason: finding.reason,
    visitId: finding.visitId,
    eventId: finding.eventId,
  }));
}

function chooseVersion(jobs: ProcessingJobDoc[]): { version: string; jobs: ProcessingJobDoc[]; rerun: "running" | "failed" | null } | null {
  const groups = new Map<string, ProcessingJobDoc[]>();
  for (const job of jobs) {
    const list = groups.get(job.pipelineVersion) ?? [];
    list.push(job);
    groups.set(job.pipelineVersion, list);
  }
  const versions = [...groups.entries()].sort((left, right) => latestTime(right[1]) - latestTime(left[1]));
  const newest = versions[0];
  if (!newest) return null;
  const finished = versions.find(([, list]) => list.some((job) => finishedReview(job)));
  if (!finished || finished[0] === newest[0]) return { version: newest[0], jobs: newest[1], rerun: null };
  const state = processingStatus(newest[1]);
  return { version: finished[0], jobs: finished[1], rerun: state === "failed" ? "failed" : "running" };
}

function finishedReview(job: ProcessingJobDoc): boolean {
  return job.status === "completed" && (job.kind === "correlate" || job.kind === "review" || job.kind === "consolidate");
}

function processingStatus(jobs: ProcessingJobDoc[]): ProcessingState {
  if (jobs.length === 0) return "none";
  if (jobs.some((job) => job.status === "failed")) return "failed";
  if (jobs.every((job) => job.status === "completed")) return "ready";
  return "running";
}

function latestTime(jobs: ProcessingJobDoc[]): number {
  return jobs.reduce((latest, job) => Math.max(latest, job.createdAt.getTime()), 0);
}

function tally(jobs: ProcessingJobDoc[]): { frames: number; tracks: number; crossings: number } {
  let frames = 0;
  let tracks = 0;
  let crossings = 0;
  let consolidatedTracks = false;
  for (const job of jobs) {
    const result = job.result;
    if (!result) continue;
    const kind = job.kind ?? "video";
    if (kind === "extract") frames += result.frameCount;
    if (kind === "consolidate") {
      crossings += result.crossingCount;
      tracks += result.trackCount;
      consolidatedTracks = true;
    }
  }
  if (!consolidatedTracks) {
    for (const job of jobs) {
      if ((job.kind ?? "video") === "video" && job.result) tracks += job.result.trackCount;
    }
  }
  return { frames, tracks, crossings };
}

function hex(value: ObjectId | null | undefined): string | null {
  return value ? value.toHexString() : null;
}
