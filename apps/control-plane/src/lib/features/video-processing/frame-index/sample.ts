import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import { CONVERT_TIMEOUT_MS, ffmpegPath, runTool } from "@/lib/features/video-processing/media";

const SHOWINFO = /n:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:([0-9]+(?:\.[0-9]+)?)/g;

export type ParsedFrame = {
  sequence: number;
  pts: number;
  ptsSeconds: number;
};

export type SampledFrame = ParsedFrame & {
  sourceTimestamp: Date;
  imagePath: string | null;
};

export type FrameIndexDoc = SampledFrame & {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  videoFileId: ObjectId;
  processingJobId: ObjectId;
  pipelineVersion: string;
};

export function parseShowinfo(stderr: string): ParsedFrame[] {
  const frames: ParsedFrame[] = [];
  for (const match of stderr.matchAll(SHOWINFO)) {
    const sequence = Number(match[1]);
    const pts = Number(match[2]);
    const ptsSeconds = Number(match[3]);
    if (!Number.isFinite(sequence) || !Number.isFinite(pts) || !Number.isFinite(ptsSeconds)) {
      throw new Error("Frame is missing a presentation timestamp");
    }
    frames.push({ sequence, pts, ptsSeconds });
  }
  return frames;
}

export function sourceTimestamp(sourceStart: Date, ptsSeconds: number): Date {
  return new Date(sourceStart.getTime() + Math.round(ptsSeconds * 1000));
}

/** Frame Extractor. Ingestion only. Inference reads the stored frame index. */
export async function sampleVideo(input: {
  inputPath: string;
  outputDir: string;
  samplingFps: number;
  segmentStartSeconds: number;
  segmentEndSeconds: number;
  sourceStart: Date;
}): Promise<SampledFrame[]> {
  if (!(input.samplingFps > 0) || !Number.isFinite(input.samplingFps)) {
    throw new Error("Sampling fps must be a positive number");
  }
  await mkdir(input.outputDir, { recursive: true });
  const interval = (1 / input.samplingFps).toFixed(6);
  const filter = `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${interval})',showinfo`;
  const { stderr } = await runTool(ffmpegPath(), [
    "-hide_banner",
    "-nostats",
    "-y",
    "-i",
    input.inputPath,
    "-ss",
    String(input.segmentStartSeconds),
    "-to",
    String(input.segmentEndSeconds),
    "-map",
    "0:v:0",
    "-vf",
    filter,
    "-fps_mode",
    "vfr",
    path.join(input.outputDir, "frame_%08d.jpg"),
  ], 32 * 1024 * 1024, CONVERT_TIMEOUT_MS);
  const parsed = parseShowinfo(stderr);
  if (parsed.length === 0) throw new Error("No frames sampled");
  const images = (await readdir(input.outputDir)).filter((name) => name.endsWith(".jpg")).sort();
  if (images.length !== parsed.length) {
    throw new Error(`Sampled frame count ${parsed.length} does not match image count ${images.length}`);
  }
  return parsed.map((frame, index) => {
    const image = images[index];
    if (!image) throw new Error("Sampled image is missing");
    return {
      ...frame,
      sourceTimestamp: sourceTimestamp(input.sourceStart, frame.ptsSeconds),
      imagePath: path.join(input.outputDir, image),
    };
  });
}

export async function insertFrameIndex(db: Db, frames: FrameIndexDoc[]): Promise<void> {
  if (frames.length === 0) return;
  await db.collection<FrameIndexDoc>(VideoCollections.frames).insertMany(frames);
}

export async function listFrameIndex(db: Db, processingJobId: ObjectId): Promise<FrameIndexDoc[]> {
  return db.collection<FrameIndexDoc>(VideoCollections.frames).find({ processingJobId }).sort({ sequence: 1 }).toArray();
}
