import type { PersonDetector } from "@/lib/features/video-processing/detection/provider";
import { crossingDemoBox, scriptedDetector } from "@/lib/features/video-processing/detection/scripted";

export function detectorFromEnv(): PersonDetector | null {
  if (process.env.VIDEO_PROCESSING !== "1") return null;
  if (process.env.VIDEO_DETECTOR !== "scripted-crossing") return null;
  return scriptedDetector("scripted-crossing", "1", (frame) => [crossingDemoBox(frame.ptsSeconds)]);
}
