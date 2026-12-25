export const jobStatuses: Record<string, string> = { queued: "Waiting", running: "Running", completed: "Finished", failed: "Failed", blocked: "Waiting for an earlier step" };
export const jobKinds: Record<string, string> = {
  "direction-count": "Count entries and exits", normalize: "Prepare the video", extract: "Take out frames", video: "Find people",
  consolidate: "Join the parts", correlate: "Match visits", review: "Look for doubts", enroll: "Enroll a person",
};
export const jobStages: Record<string, string> = { prepare: "Prepare the video", detect: "Find people in samples", track: "Follow each person", direction: "Decide entry or exit" };
export const logServices: Record<string, string> = { web: "Web app", worker: "Video worker", reporting: "WhatsApp replies" };
export const logLevels: Record<string, string> = { error: "Error", critical: "Error", warning: "Warning" };
