import type { DiagnosticJob, DiagnosticRecording } from "@/lib/features/video-processing/diagnostics";

export type Verdict = {
  state: "done" | "running" | "waiting" | "failed" | "deleted" | "none";
  title: string;
  /** What to do next. Empty when there is nothing to do. */
  advice: string;
  /** Where it stopped. */
  stage: string | null;
  /** The worker's own message. */
  error: string | null;
};
export type Check = { id: string; label: string; state: "ok" | "problem" | "note"; text: string };

/** The messages of the worker (pipeline/, providers/ and tools.py) and ffmpeg. Change them together. */
const REASONS: [RegExp, title: string, advice: string][] = [
  [/stopped unexpectedly/i, "The worker stopped during this recording three times.", "Look for the last log lines before it stopped. A very large recording can use up the server’s memory. Then try again."],
  [/took longer than/i, "A step took too long and was stopped.", "Check the load on the server, then try again. A shorter clip may work."],
  [/YOLOX|counting' extra|not commercially usable/i, "This server cannot detect people yet: a model or package is missing.", "Install it on the worker (see README), then try again. Every recording fails until then."],
  [/read its frame rate/i, "The worker could not open the video.", "Check that the file is still in storage. If it is, export the clip again as MP4 with H.264 video."],
  [/no such file|not found: |ENOENT/i, "The video file is missing from storage.", "Check the storage folder and that the worker can read it. Then try again."],
  [/no space left/i, "The disk is full.", "Free some space on the server, then try again."],
  [/could be decoded|could not decode|could not read a sampled|no frames sampled|stream is missing/i, "The video opens, but its picture cannot be read. The file is probably damaged or cut short.", "Export the clip again as MP4 with H.264 video and upload it again. Trying again will not help."],
  [/moov atom|invalid data/i, "This is not a complete video file.", "Export the clip again as MP4 with H.264 video and upload it again. Trying again will not help."],
  [/recording was deleted/i, "The recording was deleted while it was being processed.", ""],
  [/ffmpeg|ffprobe/i, "The video could not be prepared.", "Read the message below. Exporting the clip again as MP4 with H.264 video often helps."],
];

function reasonFor(error: string | null): { title: string; advice: string } {
  const known = REASONS.find(([pattern]) => pattern.test(error ?? ""));
  return known ? { title: known[1], advice: known[2] }
    : { title: "Processing stopped with an error this page has no explanation for.", advice: "Read the message and the log lines below." };
}

/** What happened to one recording in one run. */
export function verdictOf(recording: DiagnosticRecording, jobs: DiagnosticJob[], counts: { entered: number; exited: number } | null, checks: Check[]): Verdict {
  const say = (state: Verdict["state"], title: string, advice = "", stage: string | null = null, error: string | null = null): Verdict => ({ state, title, advice, stage, error });
  if (recording.status === "deleted") return say("deleted", "The recording was deleted. Its counts may still be in reports.");
  if (recording.status === "unsupported") {
    const { title, advice } = reasonFor(recording.unsupportedReason);
    return say("failed", title, advice, null, recording.unsupportedReason);
  }
  if (recording.status === "incoming") return say("waiting", "The recording is still being received.");
  if (!jobs.length) return say("none", "This recording has not been counted.", "Select Count again to queue it.");
  const failed = jobs.find((job) => job.status === "failed");
  if (failed) {
    const { title, advice } = reasonFor(failed.error);
    return say("failed", title, advice, failed.stages.find((stage) => stage.state === "failed")?.id ?? failed.kind, failed.error);
  }
  const running = jobs.find((job) => job.status === "running");
  if (running?.stalled) return say("running", "Its worker stopped responding.", "It starts again by itself, three times at most.", running.stage);
  if (running) return say("running", "The worker is processing it now.", "", running.stage);
  if (jobs.some((job) => job.status !== "completed")) return say("waiting", "It is waiting for the video worker.", "If it waits long, check the worker on the Health page.");
  const title = counts ? `Finished: ${counts.entered} entered and ${counts.exited} exited.` : "Finished.";
  return checks.some((check) => check.state === "problem")
    ? say("done", title, "A check below found a problem, so the count may be wrong.") : say("done", title);
}
