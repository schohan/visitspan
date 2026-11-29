import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { TrackPath } from "@/lib/features/video-processing/tracks/associate";

export type Line = { x1: number; y1: number; x2: number; y2: number };
export type EntryDirection = "positive" | "negative";
export type Boundary = { line: Line; entryDirection: EntryDirection };
export type CrossingDirection = "entry" | "exit";

export type CrossingDraft = {
  trackKey: string;
  linkKey: string | null;
  direction: CrossingDirection;
  confidence: number;
  sourceTimestamp: Date;
  line: Line;
};

export type CrossingDoc = CrossingDraft & {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  videoFileId: ObjectId;
  processingJobId: ObjectId;
  pipelineVersion: string;
};

export function assertBoundary(boundary: Boundary): void {
  const { line } = boundary;
  for (const value of [line.x1, line.y1, line.x2, line.y2]) {
    if (!Number.isFinite(value)) throw new Error("Boundary coordinates must be finite numbers");
  }
  if (line.x1 === line.x2 && line.y1 === line.y2) throw new Error("Boundary line must have length");
  if (boundary.entryDirection !== "positive" && boundary.entryDirection !== "negative") {
    throw new Error("Entry direction must be positive or negative");
  }
}

export function detectCrossings(tracks: TrackPath[], boundary: Boundary): CrossingDraft[] {
  assertBoundary(boundary);
  const crossings: CrossingDraft[] = [];
  for (const track of tracks) {
    let lastMovement: EntryDirection | null = null;
    let previous: { x: number; y: number; sourceTimestamp: Date } | null = null;
    const points = [...track.points].sort((left, right) => left.sequence - right.sequence);
    for (const current of points) {
      if (side(boundary.line, current) === 0) continue;
      if (previous) {
        const before = side(boundary.line, previous);
        const after = side(boundary.line, current);
        const movement: EntryDirection | null = before < 0 && after > 0 ? "positive" : before > 0 && after < 0 ? "negative" : null;
        if (movement && movement !== lastMovement) {
          const hit = segmentIntersection(previous, current, boundary.line);
          if (hit) {
            lastMovement = movement;
            crossings.push({
              trackKey: track.trackKey,
              linkKey: track.linkKey ?? null,
              direction: movement === boundary.entryDirection ? "entry" : "exit",
              confidence: interior(hit, boundary.line) ? 0.9 : 0.6,
              sourceTimestamp: current.sourceTimestamp,
              line: boundary.line,
            });
          }
        }
      }
      previous = current;
    }
  }
  return crossings;
}

export async function insertCrossings(db: Db, crossings: CrossingDoc[]): Promise<void> {
  if (crossings.length === 0) return;
  await db.collection<CrossingDoc>(VideoCollections.crossings).insertMany(crossings);
}

function side(line: Line, point: { x: number; y: number }): number {
  return cross(line.x2 - line.x1, line.y2 - line.y1, point.x - line.x1, point.y - line.y1);
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function segmentIntersection(from: { x: number; y: number }, to: { x: number; y: number }, line: Line): { x: number; y: number } | null {
  const rx = to.x - from.x;
  const ry = to.y - from.y;
  const sx = line.x2 - line.x1;
  const sy = line.y2 - line.y1;
  const denom = cross(rx, ry, sx, sy);
  if (Math.abs(denom) < 1e-12) return null;
  const qpx = line.x1 - from.x;
  const qpy = line.y1 - from.y;
  const t = cross(qpx, qpy, sx, sy) / denom;
  const u = cross(qpx, qpy, rx, ry) / denom;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { x: from.x + t * rx, y: from.y + t * ry };
}

function interior(hit: { x: number; y: number }, line: Line): boolean {
  const dx = line.x2 - line.x1;
  const dy = line.y2 - line.y1;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return false;
  const t = ((hit.x - line.x1) * dx + (hit.y - line.y1) * dy) / lengthSquared;
  return t > 0.05 && t < 0.95;
}
