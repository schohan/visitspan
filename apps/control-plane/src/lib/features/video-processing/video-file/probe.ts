import { isRecord } from "@/lib/validate";
import { ffprobePath, PROBE_TIMEOUT_MS, runTool } from "@/lib/features/video-processing/media";

export type VideoProbe = {
  codec: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  frameRate: number | null;
  creationTime: Date | null;
  rotation: number | null;
};

/** Video Metadata. Ingestion only: codec, duration, resolution, frame rate, rotation, and creation time. */
export async function probeVideo(filePath: string): Promise<VideoProbe> {
  const { stdout } = await runTool(
    ffprobePath(),
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
    8 * 1024 * 1024,
    PROBE_TIMEOUT_MS,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("ffprobe returned invalid JSON");
  }
  if (!isRecord(parsed)) throw new Error("ffprobe returned an unexpected payload");
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((stream) => isRecord(stream) && stream.codec_type === "video");
  if (!isRecord(video)) throw new Error("Video stream is missing");
  const format = isRecord(parsed.format) ? parsed.format : {};
  const tags = isRecord(format.tags) ? format.tags : {};
  const streamTags = isRecord(video.tags) ? video.tags : {};
  return {
    codec: stringOrNull(video.codec_name),
    width: numberOrNull(video.width),
    height: numberOrNull(video.height),
    durationSeconds: numberOrNull(format.duration) ?? numberOrNull(video.duration),
    frameRate: parseRate(video.avg_frame_rate),
    creationTime: quickTimeCreationDate(tags) ?? quickTimeCreationDate(streamTags)
      ?? dateOrNull(tags.creation_time) ?? dateOrNull(streamTags.creation_time),
    rotation: rotationOf(video, streamTags),
  };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function parseRate(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const [numerator, denominator] = value.split("/");
  const num = Number(numerator);
  const den = Number(denominator ?? 1);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

function rotationOf(video: Record<string, unknown>, tags: Record<string, unknown>): number | null {
  const tagged = numberOrNull(tags.rotate);
  if (tagged !== null) return tagged;
  const side = Array.isArray(video.side_data_list) ? video.side_data_list : [];
  for (const item of side) {
    if (!isRecord(item)) continue;
    const rotation = numberOrNull(item.rotation);
    if (rotation !== null) return rotation;
  }
  return null;
}

function quickTimeCreationDate(tags: Record<string, unknown>): Date | null {
  const value = tags["com.apple.quicktime.creationdate"];
  if (typeof value !== "string") return null;
  const timestamp = value.trim();
  // QuickTime also allows calendar dates, which do not identify a recording start.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)) return null;
  return dateOrNull(timestamp);
}

function dateOrNull(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
