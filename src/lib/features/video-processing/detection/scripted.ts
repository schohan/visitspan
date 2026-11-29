import type { PersonDetector, DetectorBox } from "@/lib/features/video-processing/detection/provider";
import type { SampledFrame } from "@/lib/features/video-processing/frame-index/sample";

export function crossingDemoBox(ptsSeconds: number): DetectorBox {
  const center = Math.min(0.85, Math.max(0.15, 0.48 + 0.18 * Math.sin((ptsSeconds * Math.PI) / 1.1)));
  return { x: center - 0.15, y: 0.3, width: 0.3, height: 0.4, confidence: 0.99 };
}

export function scriptedDetector(
  name: string,
  modelVersion: string,
  script: (frame: SampledFrame) => DetectorBox[],
): PersonDetector {
  return {
    name,
    modelVersion,
    detect: (frame) => Promise.resolve(script(frame)),
  };
}
