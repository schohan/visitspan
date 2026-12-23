import { execFileSync } from "node:child_process";

/** A short generated clip with no people in it. `label` makes each clip a different file. */
export function doorwayVideo(path: string, label = "doorway"): string {
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=8",
    "-metadata", `comment=${label}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", path]);
  return path;
}
