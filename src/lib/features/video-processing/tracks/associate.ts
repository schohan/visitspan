import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { DetectorBox } from "@/lib/features/video-processing/detection/provider";
import { VideoCollections } from "@/lib/features/video-processing/collections";

export type Detection = DetectorBox & {
  sequence: number;
  ptsSeconds: number;
  sourceTimestamp: Date;
};

export type TrackPoint = {
  sequence: number;
  ptsSeconds: number;
  sourceTimestamp: Date;
  x: number;
  y: number;
};

export type TrackPath = {
  trackKey: string;
  linkKey?: string | null;
  points: TrackPoint[];
};

export type TrackDoc = TrackPath & {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  videoFileId: ObjectId;
  processingJobId: ObjectId;
  pipelineVersion: string;
  startedAt: Date;
  endedAt: Date;
};

type ActiveTrack = {
  trackKey: string;
  linkKey: string | null;
  points: TrackPoint[];
  lastBox: DetectorBox;
  missed: number;
};

export function associateTracks(detections: Detection[], options?: { iouThreshold?: number; maxMissed?: number }): TrackPath[] {
  const threshold = options?.iouThreshold ?? 0.3;
  const maxMissed = options?.maxMissed ?? 5;
  const groups = new Map<number, Detection[]>();
  for (const detection of detections) {
    const list = groups.get(detection.sequence) ?? [];
    list.push(detection);
    groups.set(detection.sequence, list);
  }
  const sequences = [...groups.keys()].sort((left, right) => left - right);
  let active: ActiveTrack[] = [];
  const finished: TrackPath[] = [];
  let nextId = 1;

  for (const sequence of sequences) {
    const frame = groups.get(sequence) ?? [];
    const existingCount = active.length;
    const pairs: { score: number; trackIndex: number; detectionIndex: number }[] = [];
    frame.forEach((detection, detectionIndex) => {
      for (let trackIndex = 0; trackIndex < existingCount; trackIndex += 1) {
        const track = active[trackIndex];
        if (!track) continue;
        const score = iou(track.lastBox, detection);
        if (score >= threshold) pairs.push({ score, trackIndex, detectionIndex });
      }
    });
    pairs.sort((left, right) => right.score - left.score);
    const usedTracks = new Set<number>();
    const usedDetections = new Set<number>();
    for (const pair of pairs) {
      if (usedTracks.has(pair.trackIndex) || usedDetections.has(pair.detectionIndex)) continue;
      const detection = frame[pair.detectionIndex];
      const track = active[pair.trackIndex];
      if (!detection || !track) continue;
      usedTracks.add(pair.trackIndex);
      usedDetections.add(pair.detectionIndex);
      track.points.push(centerOf(detection));
      track.lastBox = detection;
      track.missed = 0;
      if (!track.linkKey && detection.linkKey) track.linkKey = detection.linkKey;
    }
    for (let index = 0; index < frame.length; index += 1) {
      if (usedDetections.has(index)) continue;
      const detection = frame[index];
      if (!detection) continue;
      active.push({
        trackKey: `t${nextId}`,
        linkKey: detection.linkKey ?? null,
        points: [centerOf(detection)],
        lastBox: detection,
        missed: 0,
      });
      nextId += 1;
    }
    const survivors: ActiveTrack[] = [];
    for (let index = 0; index < existingCount; index += 1) {
      const track = active[index];
      if (!track) continue;
      if (usedTracks.has(index)) {
        survivors.push(track);
        continue;
      }
      track.missed += 1;
      if (track.missed > maxMissed) finished.push({ trackKey: track.trackKey, linkKey: track.linkKey, points: track.points });
      else survivors.push(track);
    }
    active = survivors.concat(active.slice(existingCount));
  }

  for (const track of active) finished.push({ trackKey: track.trackKey, linkKey: track.linkKey, points: track.points });
  return finished.sort((left, right) => left.trackKey.localeCompare(right.trackKey, "en", { numeric: true }));
}

export async function insertTracks(db: Db, tracks: TrackDoc[]): Promise<void> {
  if (tracks.length === 0) return;
  await db.collection<TrackDoc>(VideoCollections.tracks).insertMany(tracks);
}

function centerOf(detection: Detection): TrackPoint {
  return {
    sequence: detection.sequence,
    ptsSeconds: detection.ptsSeconds,
    sourceTimestamp: detection.sourceTimestamp,
    x: detection.x + detection.width / 2,
    y: detection.y + detection.height / 2,
  };
}

function iou(left: DetectorBox, right: DetectorBox): number {
  const x1 = Math.max(left.x, right.x);
  const y1 = Math.max(left.y, right.y);
  const x2 = Math.min(left.x + left.width, right.x + right.width);
  const y2 = Math.min(left.y + left.height, right.y + right.height);
  const width = x2 - x1;
  const height = y2 - y1;
  if (width <= 0 || height <= 0) return 0;
  const intersection = width * height;
  const union = left.width * left.height + right.width * right.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}
