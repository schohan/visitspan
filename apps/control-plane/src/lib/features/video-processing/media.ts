import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { resolveLocalPath } from "@/lib/load-env";
import { settings } from "@/lib/settings";

export const PROBE_TIMEOUT_MS = 60_000;
export const CONVERT_TIMEOUT_MS = 2 * 60 * 60_000;

const execFileAsync = promisify(execFile);

export function ffmpegPath(): string {
  return mediaToolPath(settings.ffmpegPath);
}

export function ffprobePath(): string {
  return mediaToolPath(settings.ffprobePath);
}

function mediaToolPath(command: string): string {
  return basename(command) === command ? command : resolveLocalPath(command);
}

export async function runTool(command: string, args: string[], maxBuffer: number, timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(command, args, { maxBuffer, timeout: timeoutMs, killSignal: "SIGKILL" });
    return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error ? String((error as { stderr?: unknown }).stderr ?? "") : "";
    if (typeof error === "object" && error !== null && "killed" in error && error.killed && "signal" in error && error.signal === "SIGKILL") {
      throw new Error(`${basename(command)} took too long`);
    }
    const message = error instanceof Error ? error.message : "unknown tool failure";
    throw new Error(`${command} failed: ${stderr.slice(-800) || message}`);
  }
}
