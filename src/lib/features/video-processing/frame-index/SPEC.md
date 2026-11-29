# FrameIndex

Sampled frames for one processing job, each tied to the original presentation timestamp.

## Sampling

FFmpeg selects frames at the job's sampling rate and prints `pts` and `pts_time` through `showinfo`. The saved sequence is the sampled-frame number. The saved clock is `sourceStart + pts_time`.

Variable frame timing stays in `pts_time`. A later frame can land off the nominal `sequence / fps` grid, and the stored timestamp follows `pts_time`.

## Fields

- `sequence`
- `pts` in stream time-base ticks
- `ptsSeconds`
- `sourceTimestamp`
- `imagePath` of the extracted JPEG, or null when extraction is not requested

## Invariants

- A job retry deletes and rewrites that job's frame documents.
- Sampling fails when a selected frame has no presentation timestamp.
- Sampling fails when the showinfo count and the JPEG count disagree.
