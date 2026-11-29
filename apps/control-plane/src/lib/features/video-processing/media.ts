import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { resolveLocalPath } from "@/lib/load-env";

const execFileAsync = promisify(execFile);

export function ffmpegPath(): string {
  return mediaToolPath(process.env.FFMPEG_PATH?.trim() || "ffmpeg");
}

export function ffprobePath(): string {
  return mediaToolPath(process.env.FFPROBE_PATH?.trim() || "ffprobe");
}

function mediaToolPath(command: string): string {
  return basename(command) === command ? command : resolveLocalPath(command);
}

export async function runTool(command: string, args: string[], maxBuffer: number): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(command, args, { maxBuffer });
    return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error ? String((error as { stderr?: unknown }).stderr ?? "") : "";
    const message = error instanceof Error ? error.message : "unknown tool failure";
    throw new Error(`${command} failed: ${stderr.slice(-800) || message}`);
  }
}
