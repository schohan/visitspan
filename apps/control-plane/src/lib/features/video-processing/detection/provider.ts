import type { SampledFrame } from "@/lib/features/video-processing/frame-index/sample";

export type DetectorBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  linkKey?: string | null;
};

export interface PersonDetector {
  readonly name: string;
  readonly modelVersion: string;
  detect(frame: SampledFrame): Promise<DetectorBox[]>;
}
