import { open, type FileHandle } from "node:fs/promises";
import { LOG_FILES, logPath, type LogService } from "@/lib/log";

const CHUNK = 256 * 1024;
const LINE_TIME = /"time": ?"([^"]+)"/;
/** Workers share a file, so a line can land just after a slightly newer one. */
const DISORDER_MS = 60_000;

export type RawLine = { service: LogService; time: number; text: string };

/** The kept lines of several services, newest first, from `from` up to and including `until`. */
export async function* newestLines(services: readonly LogService[], from: number, until: number): AsyncGenerator<RawLine> {
  const sources = services.map((service) => serviceLines(service, from, until));
  try {
    const heads = await Promise.all(sources.map((source) => source.next()));
    for (;;) {
      let newest = -1;
      heads.forEach((head, index) => {
        if (!head.done && (newest < 0 || head.value.time > heads[newest]!.value!.time)) newest = index;
      });
      if (newest < 0) return;
      yield heads[newest]!.value as RawLine;
      heads[newest] = await sources[newest]!.next();
    }
  } finally {
    await Promise.all(sources.map((source) => source.return(undefined)));
  }
}

async function* serviceLines(service: LogService, from: number, until: number): AsyncGenerator<RawLine, undefined> {
  const files = await openAll(service);
  try {
    for (const file of files) {
      for await (const text of backwards(file, until)) {
        const time = timeOf(text);
        if (time === null || time > until) continue;
        if (time < from - DISORDER_MS) return;
        if (time >= from) yield { service, time, text };
      }
    }
  } finally {
    await Promise.all(files.map((file) => file.close()));
  }
}

/** Opened together, newest first, so a file renamed during the search is still read once. */
async function openAll(service: LogService): Promise<FileHandle[]> {
  const files: FileHandle[] = [];
  const seen = new Set<number>();
  for (let index = 0; index < LOG_FILES; index += 1) {
    const file = await open(logPath(service, index)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!file) continue;
    const { ino } = await file.stat();
    if (seen.has(ino)) await file.close();
    else files.push(file);
    seen.add(ino);
  }
  return files;
}

async function* backwards(file: FileHandle, until: number): AsyncGenerator<string> {
  let end = await endFor(file, until);
  let rest = Buffer.alloc(0);
  while (end > 0) {
    const start = Math.max(0, end - CHUNK);
    const data = Buffer.concat([await read(file, start, end), rest]);
    // The first line may begin in the part before this one.
    const cut = start === 0 ? 0 : data.indexOf(10) + 1;
    end = start;
    if (start > 0 && cut === 0) { rest = data; continue; }
    rest = data.subarray(0, cut);
    yield* data.subarray(cut).toString("utf8").split("\n").reverse().filter(Boolean);
  }
}

/** Where to start reading for lines up to `until`: at or a little after the last of them. */
async function endFor(file: FileHandle, until: number): Promise<number> {
  const { size } = await file.stat();
  let [low, high] = [0, size];
  while (high - low > CHUNK) {
    const middle = Math.floor((low + high) / 2);
    const part = (await read(file, middle, Math.min(size, middle + CHUNK / 4))).toString("utf8");
    const time = timeOf(part.slice(part.indexOf("\n") + 1));
    if (time !== null && time > until + DISORDER_MS) high = middle;
    else low = middle;
  }
  return Math.min(size, high + CHUNK);
}

async function read(file: FileHandle, start: number, end: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(end - start), 0, end - start, start);
  return buffer.subarray(0, bytesRead);
}

function timeOf(text: string): number | null {
  const time = Date.parse(LINE_TIME.exec(text)?.[1] ?? "");
  return Number.isNaN(time) ? null : time;
}
