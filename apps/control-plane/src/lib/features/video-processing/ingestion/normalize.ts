import path from "node:path";
import { CONVERT_TIMEOUT_MS, ffmpegPath, runTool } from "@/lib/features/video-processing/media";
import { probeVideo, type VideoProbe } from "@/lib/features/video-processing/video-file/probe";

const SUPPORTED_CODECS = new Set(["h264", "hevc", "h265"]);

export function needsNormalization(probe: VideoProbe): boolean {
  const codec = probe.codec?.toLowerCase() ?? "";
  if (!SUPPORTED_CODECS.has(codec)) return true;
  if ((probe.rotation ?? 0) % 360 !== 0) return true;
  return probe.creationTime === null;
}

export function normalizedPath(inputPath: string): string {
  const extension = path.extname(inputPath);
  const stem = extension ? inputPath.slice(0, -extension.length) : inputPath;
  return `${stem}.normalized.mp4`;
}

export async function normalizeVideo(input: {
  inputPath: string;
  outputPath: string;
  sourceStart: Date;
}): Promise<{ outputPath: string; normalized: boolean; probe: VideoProbe }> {
  const probed = await probeVideo(input.inputPath);
  if (!needsNormalization(probed)) {
    return { outputPath: input.inputPath, normalized: false, probe: probed };
  }
  const creation = probed.creationTime ?? input.sourceStart;
  const stamp = creation.toISOString().replace(/\.\d{3}Z$/, "Z");
  const codec = probed.codec?.toLowerCase() ?? "";
  const rotate = (probed.rotation ?? 0) % 360 !== 0;
  const copy = SUPPORTED_CODECS.has(codec) && !rotate;
  const args = copy
    ? ["-y", "-hide_banner", "-loglevel", "error", "-i", input.inputPath, "-map", "0:v:0", "-c", "copy", "-metadata", `creation_time=${stamp}`, input.outputPath]
    : ["-y", "-hide_banner", "-loglevel", "error", "-i", input.inputPath, "-map", "0:v:0", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", "-metadata", `creation_time=${stamp}`, input.outputPath];
  await runTool(ffmpegPath(), args, 8 * 1024 * 1024, CONVERT_TIMEOUT_MS);
  const after = await probeVideo(input.outputPath);
  return { outputPath: input.outputPath, normalized: true, probe: after };
}
