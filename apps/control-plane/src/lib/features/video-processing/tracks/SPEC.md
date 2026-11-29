# Track

Associate detections across sampled frames inside one camera and one processing job.

## Identity

`trackKey` values (`t1`, `t2`, …) are unique for the job. They are not person ids and are not valid on another camera.

## Association

Greedy IoU matching, default threshold 0.3. A track can miss up to 5 sampled frames before it closes. The stored point is the box center.

## Fields

- `cameraId`
- `trackKey`
- `points[]` with `sequence`, `ptsSeconds`, `sourceTimestamp`, and center `x`, `y`
- `startedAt` and `endedAt` from the first and last point
