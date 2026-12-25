import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { isDuplicateKey, VideoCollections } from "@/lib/features/video-processing/collections";
import { needsNormalization } from "@/lib/features/video-processing/ingestion/normalize";
import { probeVideo } from "@/lib/features/video-processing/video-file/probe";

export type VideoFileDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  checksumSha256: string;
  storageKey: string;
  byteSize: number;
  sourceStart: Date;
  /** Where the start time came from: the uploader, the video itself, the file's last change or its name. Missing on older files. */
  startFrom?: "given" | "video" | "modified" | "name";
  sourceEnd: Date | null;
  durationSeconds: number | null;
  codec: string | null;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  immutable: true;
  status?: "ready" | "unsupported" | "deleted" | "incoming";
  normalization?: "needed" | "ready";
  rotation?: number | null;
  normalizedKey?: string | null;
  unsupportedReason?: string | null;
  originalName?: string | null;
  deletedAt?: Date | null;
  createdAt: Date;
};

export type RegisterVideoFileInput = {
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  path: string;
  sourceStart?: Date;
  startFrom?: VideoFileDoc["startFrom"];
};

export async function registerVideoFile(
  db: Db,
  input: RegisterVideoFileInput,
): Promise<{ file: VideoFileDoc; created: boolean }> {
  const fileStat = await stat(input.path);
  if (!fileStat.isFile()) throw new Error("Video path is not a file");
  const checksumSha256 = await sha256File(input.path);
  const existing = await db.collection<VideoFileDoc>(VideoCollections.files).findOne({
    organizationId: input.organizationId,
    cameraId: input.cameraId,
    checksumSha256,
  });
  if (existing) return { file: existing, created: false };

  const probed = await probeVideo(input.path);
  const sourceStart = input.sourceStart ?? probed.creationTime;
  if (!sourceStart) throw new Error("sourceStart is required when the file has no creation_time");
  const sourceEnd = probed.durationSeconds === null ? null : new Date(sourceStart.getTime() + Math.round(probed.durationSeconds * 1000));
  const doc: VideoFileDoc = {
    _id: new ObjectId(),
    organizationId: input.organizationId,
    locationId: input.locationId,
    cameraId: input.cameraId,
    checksumSha256,
    storageKey: input.path,
    byteSize: fileStat.size,
    sourceStart,
    startFrom: input.sourceStart ? input.startFrom ?? "given" : "video",
    sourceEnd,
    durationSeconds: probed.durationSeconds,
    codec: probed.codec,
    width: probed.width,
    height: probed.height,
    frameRate: probed.frameRate,
    rotation: probed.rotation,
    normalization: needsNormalization(probed) ? "needed" : "ready",
    normalizedKey: null,
    immutable: true,
    status: "ready",
    createdAt: new Date(),
  };
  try {
    await db.collection<VideoFileDoc>(VideoCollections.files).insertOne(doc);
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const raced = await db.collection<VideoFileDoc>(VideoCollections.files).findOne({
      organizationId: input.organizationId,
      cameraId: input.cameraId,
      checksumSha256,
    });
    if (!raced) throw error;
    return { file: raced, created: false };
  }
  return { file: doc, created: true };
}

export async function findVideoFile(db: Db, organizationId: ObjectId, videoFileId: ObjectId): Promise<VideoFileDoc | null> {
  return db.collection<VideoFileDoc>(VideoCollections.files).findOne({ _id: videoFileId, organizationId });
}

export function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  return new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}
