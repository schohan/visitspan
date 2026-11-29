# PersonEvent

A boundary crossing recorded as `entered` or `exited`.

## Identity

`personId` is null unless a later identity stage assigns one. This slice always writes null. An event does not create a person.

## Fields

- `eventType`: `entered` or `exited`
- `sourceTimestamp` from the crossing
- `confidence` from the crossing
- `trackKey` of the camera-scoped track
- `reviewStatus`: `unreviewed`

Events belong to the processing job that produced them.
