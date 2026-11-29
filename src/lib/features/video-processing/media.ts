import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function ffmpegPath(): string {
  return process.env.FFMPEG_PATH?.trim() || "ffmpeg";
}

export function ffprobePath(): string {
  return process.env.FFPROBE_PATH?.trim() || "ffprobe";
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
