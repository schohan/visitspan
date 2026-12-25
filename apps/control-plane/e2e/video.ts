import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/** A short generated clip with no people in it. `label` makes each clip a different file. */
export function doorwayVideo(path: string, label = "doorway"): string {
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=8",
    "-metadata", `comment=${label}`, "-movflags", "+faststart", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", path]);
  return path;
}

/** A clip whose description is complete and whose picture is gone, like an export that was cut off. */
export function damagedVideo(path: string): string {
  const bytes = readFileSync(doorwayVideo(path, "damaged"));
  bytes.fill(0, bytes.indexOf("mdat") + 4);
  writeFileSync(path, bytes);
  return path;
}
