# ProcessingJob

One execution of a pipeline version over one segment of a VideoFile.

## Fields

- `pipelineVersion`: caller-defined version string. The same version and segment index return the existing job.
- `samplingFps`: positive frames per second passed to frame sampling.
- `segmentIndex`, `segmentStartSeconds`, `segmentEndSeconds`: the window, in presentation-timestamp seconds. The default window is the whole file when duration is known.
- `boundary`: virtual line and `entryDirection` of `positive` or `negative`, stored on the job so a rerun uses the same line.
- `maxVisitSeconds`: longest gap that can close a visit.
- `status`: `queued`, `running`, `completed`, or `failed`.
- `active`: true for the completed job whose events are current for that file and segment. The first completion becomes active. A newer version stays inactive until `activateProcessingJob`.

## Queue

Workers claim the oldest `queued` job. Completing a job does not delete another version's events or visits.
