export const VideoCollections = {
  files: "videoFiles",
  jobs: "processingJobs",
  frames: "frameIndex",
  diagnostics: "videoDiagnosticFrames",
  tracks: "tracks",
  crossings: "crossings",
  events: "personEvents",
  visits: "visits",
  findings: "reviewFindings",
} as const;

export function isDuplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: number }).code === 11000;
}
