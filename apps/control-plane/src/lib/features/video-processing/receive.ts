import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { Busboy, type BusboyHeaders } from "@fastify/busboy";
import { HttpError } from "@/lib/errors";
import { videoStorageDir } from "@/lib/features/video-processing/intake";

export const MAX_FILES = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ReceivedFile = { path: string; name: string; byteSize: number };
export type ReceivedForm = { files: ReceivedFile[]; field: (name: string) => string | null; fields: (name: string) => string[] };

function tooLarge(maxBytes: number): HttpError {
  return new HttpError(413, `Upload up to ${Math.floor(maxBytes / 1024 / 1024)} MB at a time`, "SIZE_LIMIT");
}

/** Counts bytes across a whole request and stops it at the limit. */
function counter(maxBytes: number): { bytes: () => number; stream: () => Transform } {
  let total = 0;
  return {
    bytes: () => total,
    stream: () => new Transform({
      transform(chunk: Buffer, _encoding, done) {
        total += chunk.length;
        if (total > maxBytes) done(tooLarge(maxBytes));
        else done(null, chunk);
      },
    }),
  };
}

// Parts arrive beside the final files, so finishing one is a rename, not a copy.
function incomingDir(): string {
  return path.join(videoStorageDir(), ".incoming");
}

async function withIncoming<T>(use: (directory: string) => Promise<T>): Promise<T> {
  await mkdir(incomingDir(), { recursive: true });
  const directory = await mkdtemp(path.join(incomingDir(), "upload-"));
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function bodyOf(request: Request): Readable {
  if (!request.body) throw new HttpError(400, "Attach 1 to 8 recordings", "VALIDATION_ERROR");
  return Readable.fromWeb(request.body as NodeReadableStream<Uint8Array>);
}

/** Streams a browser upload to disk. The files are removed when `use` returns. */
export async function receiveForm<T>(request: Request, maxBytes: number, use: (form: ReceivedForm) => Promise<T>): Promise<T> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data;.*boundary=/i.test(type)) throw new HttpError(400, "Send the recordings as a form", "VALIDATION_ERROR");
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) throw tooLarge(maxBytes);
  return withIncoming(async (directory) => {
    const values = new Map<string, string[]>();
    const files: ReceivedFile[] = [];
    const writes: Promise<void>[] = [];
    const invalid = () => new HttpError(400, "The upload could not be read", "VALIDATION_ERROR");
    const parser = Busboy({
      headers: { "content-type": type } as BusboyHeaders,
      limits: { files: MAX_FILES, fields: 32, fieldSize: 1024, parts: 48 },
    });
    parser.on("field", (name, value) => values.set(name, [...(values.get(name) ?? []), value]));
    parser.on("file", (name, stream, filename) => {
      if (name !== "file" || !filename) {
        stream.resume();
        return;
      }
      const file: ReceivedFile = { path: path.join(directory, String(files.length)), name: filename, byteSize: 0 };
      files.push(file);
      const write = pipeline(stream, createWriteStream(file.path)).then(async () => {
        file.byteSize = (await stat(file.path)).size;
      });
      // Handled below. This stops an early failure from counting as unhandled.
      write.catch(() => undefined);
      writes.push(write);
    });
    for (const limit of ["filesLimit", "fieldsLimit", "partsLimit"] as const) {
      parser.on(limit, () => parser.destroy(new HttpError(400, "Attach 1 to 8 recordings", "VALIDATION_ERROR")));
    }
    try {
      await pipeline(bodyOf(request), counter(maxBytes).stream(), parser);
      await Promise.all(writes);
    } catch (error) {
      await Promise.allSettled(writes);
      throw error instanceof HttpError || isDiskError(error) ? error : invalid();
    }
    return use({
      files,
      field: (name) => values.get(name)?.[0] ?? null,
      fields: (name) => values.get(name) ?? [],
    });
  });
}

/** Streams a raw request body to disk. The file is removed when `use` returns. */
export async function receiveFile<T>(request: Request, name: string, byteSize: number, use: (file: ReceivedFile) => Promise<T>): Promise<T> {
  return withIncoming(async (directory) => {
    const target = path.join(directory, "0");
    const count = counter(byteSize);
    await pipeline(bodyOf(request), count.stream(), createWriteStream(target));
    if (count.bytes() !== byteSize) throw new HttpError(400, "The upload was cut short", "VALIDATION_ERROR");
    return use({ path: target, name, byteSize });
  });
}

/** Removes parts left by a server that stopped during an upload. */
export async function removeStaleUploads(now: Date): Promise<number> {
  let removed = 0;
  for (const name of await readdir(incomingDir()).catch(() => [])) {
    const directory = path.join(incomingDir(), name);
    const info = await stat(directory).catch(() => null);
    if (!info || now.getTime() - info.mtimeMs < DAY_MS) continue;
    await rm(directory, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

function isDiskError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return ["ENOSPC", "EACCES", "EIO", "EROFS", "EDQUOT"].includes(code);
}
