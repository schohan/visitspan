export const StageIndex = {
  consolidate: -1,
  normalize: -2,
  correlate: -3,
  review: -4,
} as const;

export type StageName = "normalize" | "extract" | "video" | "consolidate" | "correlate" | "review";
