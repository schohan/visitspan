# VideoFile

An immutable recording registered for one camera.

## Identity

`organizationId` + `cameraId` + SHA-256 checksum. Registering the same bytes again returns the original document and does not change the storage key, source start, or checksum.

## Fields

- `storageKey`: filesystem path the worker can read. Object storage can replace the path later; the checksum stays the identity.
- `sourceStart`: caller-supplied recording start or an embedded video timestamp. The browser upload uses the original file’s last-modified time if embedded metadata is missing. Registration requires a resolved timestamp.
- `sourceEnd`: `sourceStart` plus the probed duration, or null when duration is unknown.
- Codec, width, height, duration, and frame rate come from ffprobe.

## Invariants

- No update API.
- The original file is the input to every later pipeline version.
