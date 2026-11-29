import type { TrackPath } from "@/lib/features/video-processing/tracks/associate";

export type SegmentWindow = {
  index: number;
  start: number;
  end: number;
};

/** Segment Manager. Ingestion splits a recording into processing windows. */
export function segmentWindows(
  durationSeconds: number,
  segmentDurationSeconds = 300,
  overlapSeconds = 5,
): SegmentWindow[] {
  if (!(durationSeconds > 0) || !Number.isFinite(durationSeconds)) {
    throw new Error("duration must be a positive number");
  }
  if (!(segmentDurationSeconds > 0) || !Number.isFinite(segmentDurationSeconds)) {
    throw new Error("segment duration must be a positive number");
  }
  if (!(overlapSeconds >= 0) || !Number.isFinite(overlapSeconds)) {
    throw new Error("overlap must be zero or a positive number");
  }
  if (durationSeconds <= segmentDurationSeconds) {
    return [{ index: 0, start: 0, end: durationSeconds }];
  }
  const windows: SegmentWindow[] = [];
  let index = 0;
  for (let start = 0; start < durationSeconds - 1e-6; start += segmentDurationSeconds) {
    const last = start + segmentDurationSeconds >= durationSeconds - 1e-6;
    const end = Math.min(durationSeconds, start + segmentDurationSeconds + (last ? 0 : overlapSeconds));
    windows.push({ index, start, end });
    index += 1;
  }
  return windows;
}

export function mergeSegmentTracks(
  groups: Array<{ segmentIndex: number; tracks: TrackPath[] }>,
  overlapSeconds: number,
): TrackPath[] {
  const ordered = [...groups].sort((left, right) => left.segmentIndex - right.segmentIndex);
  let merged: TrackPath[] = ordered[0]?.tracks.map(cloneTrack) ?? [];
  for (const group of ordered.slice(1)) {
    const incoming = group.tracks.map(cloneTrack);
    for (const track of incoming) {
      const first = track.points[0];
      const match = first
        ? merged.find((candidate) => {
            const last = candidate.points[candidate.points.length - 1];
            return last ? continues(last, first, overlapSeconds) : false;
          })
        : undefined;
      if (!match || !first) {
        merged.push(track);
        continue;
      }
      const lastTime = match.points[match.points.length - 1]?.sourceTimestamp.getTime() ?? 0;
      match.points.push(...track.points.filter((point) => point.sourceTimestamp.getTime() > lastTime));
      if (!match.linkKey && track.linkKey) match.linkKey = track.linkKey;
    }
  }
  return merged;
}

function cloneTrack(track: TrackPath): TrackPath {
  return {
    trackKey: track.trackKey,
    linkKey: track.linkKey,
    points: track.points.map((point) => ({ ...point })),
  };
}

function continues(
  last: { sourceTimestamp: Date; x: number; y: number },
  first: { sourceTimestamp: Date; x: number; y: number },
  overlapSeconds: number,
): boolean {
  const gap = Math.abs(first.sourceTimestamp.getTime() - last.sourceTimestamp.getTime()) / 1000;
  const distance = Math.hypot(first.x - last.x, first.y - last.y);
  return gap <= overlapSeconds + 1 && distance <= 0.2;
}
