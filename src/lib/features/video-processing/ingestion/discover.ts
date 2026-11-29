import { readdir, stat } from "node:fs/promises";
import path from "node:path";

const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".mkv", ".avi", ".ts", ".m4v"]);

export type DiscoveredRecording = {
  path: string;
  name: string;
  size: number;
  complete: boolean;
};

export function recordingIsComplete(firstSize: number, secondSize: number): boolean {
  return firstSize > 0 && firstSize === secondSize;
}

export async function isRecordingComplete(filePath: string, waitMs = 250): Promise<boolean> {
  const first = await stat(filePath);
  if (waitMs > 0) await delay(waitMs);
  const second = await stat(filePath);
  return recordingIsComplete(first.size, second.size);
}

export async function discoverRecordings(root: string, waitMs = 250): Promise<DiscoveredRecording[]> {
  const paths = await walkVideos(root);
  const found: DiscoveredRecording[] = [];
  for (const filePath of paths) {
    const complete = await isRecordingComplete(filePath, waitMs);
    const info = await stat(filePath);
    found.push({ path: filePath, name: path.basename(filePath), size: info.size, complete });
  }
  return found;
}

export function sourceStartFromNvrName(filename: string): Date | null {
  const base = path.basename(filename, path.extname(filename));
  const patterns = [
    /(?:^|[_-])(\d{4})-(\d{2})-(\d{2})[_-](\d{2})-(\d{2})-(\d{2})(?:$|[_-])/,
    /(?:^|[_-])(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})(?:$|[_-])/,
    /(?:^|[_-])(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:$|[_-])/,
  ];
  for (const pattern of patterns) {
    const match = base.match(pattern);
    if (!match) continue;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (Number.isNaN(date.getTime()) || date.getUTCMonth() !== month - 1) continue;
    return date;
  }
  return null;
}

async function walkVideos(root: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await walkVideos(full)));
      continue;
    }
    if (!VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    found.push(full);
  }
  return found.sort();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
