import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { HttpError } from "@/lib/errors";
import type { VideoFileDoc } from "@/lib/features/video-processing/video-file/register";
import { resolveLocalPath } from "@/lib/load-env";

/** Sends a recording, or the part of it a player asks for. The caller checks who may see it. */
export async function streamRecording(request: Request, file: VideoFileDoc): Promise<Response> {
  const key = file.normalizedKey || file.storageKey;
  if (!key || file.status === "unsupported" || file.status === "incoming") {
    throw new HttpError(404, "Recording media is unavailable", "MEDIA_NOT_FOUND");
  }
  const handle = await open(resolveLocalPath(key), "r").catch(() => null);
  if (!handle) throw new HttpError(404, "Recording media is unavailable", "MEDIA_NOT_FOUND");
  let streaming = false;
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size) throw new HttpError(404, "Recording media is unavailable", "MEDIA_NOT_FOUND");
    const headers = new Headers({
      "accept-ranges": "bytes",
      "content-type": key.toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4",
      "x-content-type-options": "nosniff",
    });
    const range = request.headers.get("range");
    const bounds = range === null ? { start: 0, end: info.size - 1 } : byteRange(range, info.size);
    if (!bounds) {
      headers.set("content-range", `bytes */${info.size}`);
      return new Response(null, { headers, status: 416 });
    }
    const { start, end } = bounds;
    headers.set("content-length", String(end - start + 1));
    if (range !== null) headers.set("content-range", `bytes ${start}-${end}/${info.size}`);
    const status = range === null ? 200 : 206;
    if (request.method === "HEAD") return new Response(null, { headers, status });
    const stream = Readable.toWeb(handle.createReadStream({ start, end })) as ReadableStream<Uint8Array>;
    streaming = true;
    return new Response(stream, { headers, status });
  } finally {
    if (!streaming) await handle.close();
  }
}

function byteRange(range: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start < size && start <= end ? { start, end } : null;
}
