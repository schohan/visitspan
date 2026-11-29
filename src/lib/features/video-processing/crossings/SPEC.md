# Crossing

Decide whether a camera-scoped track entered or exited by crossing a virtual line.

## Boundary

The line is in normalized frame coordinates. `entryDirection` is the sign of the line cross product:

- `positive`: a point moves from the negative side of the directed line to the positive side.
- `negative`: the opposite movement.

For a line drawn downward at `x = 0.5`, movement from left to right has a negative sign. Set `entryDirection` to `negative` when that movement is an entry.

## Rules

- A point that lands on the line does not erase the crossing. The next point off the line is compared with the previous point off the line.
- The path must intersect the line segment, not only the infinite line.
- One direction is emitted until the track crosses back.
- The crossing timestamp is the source timestamp of the point after the intersection.
- Confidence is 0.9 when the intersection sits in the inner 90% of the segment, otherwise 0.6.
- A person appearing in frame is not an entry.
