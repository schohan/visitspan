export type FaceSample = {
  width: number;
  height: number;
  blur: number | null;
  brightness: number | null;
  contrast: number | null;
  occlusion: number | null;
  imageReference: string | null;
};

export type FaceAssessment = {
  score: number;
  accepted: boolean;
  reasons: string[];
};

export function assessFace(sample: FaceSample): FaceAssessment {
  const reasons: string[] = [];
  if (sample.width < 112 || sample.height < 112) reasons.push("resolution");
  if (sample.blur !== null && sample.blur > 0.65) reasons.push("blur");
  if (sample.brightness !== null && (sample.brightness < 0.15 || sample.brightness > 0.9)) reasons.push("brightness");
  if (sample.contrast !== null && sample.contrast < 0.15) reasons.push("contrast");
  if (sample.occlusion !== null && sample.occlusion > 0.45) reasons.push("occlusion");
  return {
    score: Math.max(0, 1 - reasons.length * 0.25),
    accepted: reasons.length === 0,
    reasons,
  };
}
