import { settings } from "@/lib/settings";
export const DEFAULT_SAMPLING_FPS = 5;
export const DEFAULT_SEGMENT_SECONDS = 300;
export const DEFAULT_OVERLAP_SECONDS = 5;

export type DetectionStrategy = "single" | "primary_fallback" | "benchmark";

export type NamedProvider = {
  name: string;
  model: string;
};

export type PipelineSnapshot = {
  samplingFps: number;
  segmentDurationSeconds: number;
  overlapSeconds: number;
  identityEnabled: boolean;
  detection: {
    strategy: DetectionStrategy;
    providers: NamedProvider[];
  };
  tracking: {
    provider: "iou" | "bytetrack";
  };
  faceDetection: { provider: string };
  recognition: { provider: string };
  reid: { provider: "none" | string };
};

export function defaultSnapshot(samplingFps: number, identityEnabled: boolean): PipelineSnapshot {
  return {
    samplingFps,
    segmentDurationSeconds: DEFAULT_SEGMENT_SECONDS,
    overlapSeconds: DEFAULT_OVERLAP_SECONDS,
    identityEnabled,
    detection: {
      strategy: "single",
      providers: settings.demoDetector
        ? [{ name: "scripted-crossing", model: "scripted" }]
        : [{ name: "opencv-yolox", model: "2022nov" }],
    },
    tracking: { provider: "iou" },
    faceDetection: { provider: "none" },
    recognition: { provider: "none" },
    reid: { provider: "none" },
  };
}

export function resolveSamplingFps(input: {
  cameraFps?: number | null;
  locationFps?: number | null;
  organizationFps?: number | null;
}): number {
  for (const value of [input.cameraFps, input.locationFps, input.organizationFps]) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return DEFAULT_SAMPLING_FPS;
}
