# Person detection

Detect people in sampled frames. Downstream stages consume boxes, not a provider's native output.

## Interface

```ts
detect(frame) => { x, y, width, height, confidence }[]
```

Boxes are normalized to the frame, origin at the top left. `x` and `y` are the top-left corner.

## Providers

- `scriptedDetector` replays boxes from a function of the frame. `crossingDemoBox` walks one box across a downward line at `x = 0.5` and back, overlapping between samples so the tracker keeps one track. The test harness and `VIDEO_DETECTOR=scripted-crossing` use it.
- A model provider implements the same interface. Set `VIDEO_DETECTOR` to `scripted-crossing` only for the demo worker. An unset detector leaves queued jobs untouched.

The pipeline records `detectorName` and `detectorVersion` on the processing job.
