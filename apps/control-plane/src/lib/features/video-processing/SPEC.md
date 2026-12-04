# Video processing

VisitSpan's first slice turns one recording into a visit. The SaaS screens that manage locations, review, and analytics come after this chain is trustworthy.

```text
VideoFile (immutable, checksum, camera, source time range)
  → ProcessingJob (pipeline version, fps, segment window)
    → FrameIndex (frame number, PTS, source timestamp)
      → Track (camera-scoped, never a global identity)
        → Crossing (virtual line, direction, confidence)
          → PersonEvent (entered | exited, personId nullable)
            → Visit (entry, exit, duration, status)
```

Each stage has its own folder, spec, and code. These TypeScript modules are the reference contract. The Python app in `apps/execution-plane/` executes the same chain.

Ingestion prepares the recording. Inference starts at detection. The module split and the remaining work are in `docs/architecture/processing-plane.md`.

## Store

MongoDB is the system of record. Every tenant-owned document carries `organizationId`. Video bytes stay on disk; MongoDB stores the checksum and storage key. Derived rows belong to one processing job. A later pipeline version inserts a new job and new derived documents.

## Clock

`sourceTimestamp = sourceStart + presentation timestamp`. Sequence numbers are not a clock. A missing exit time stays null.

## Run

`runProcessingJob` executes one job with a `PersonDetector`. The Node worker claims queued jobs only when `VIDEO_PROCESSING=1` and a detector is configured. Leave that unset. The default worker process stays idle, and the Python worker owns execution.

## Door-camera proof of concept

The default upload and reprocessing flow counts anonymous door passages from fixed, door-facing footage. A person who approaches and passes the bottom or lower side of the image counts as an entry. The reverse motion counts as an exit, including when the person is already visible in the opening frame and their track shows sustained movement away from the door. The exit timestamp is the track's first observed frame. The worker uses changes in apparent size and motion near the image edges. It excludes stationary and uncertain tracks and shows their classifications in diagnostics.

Each track is anonymous and belongs to a recording run. Counting produces entry and exit totals and seekable passage timestamps. Cross-recording identity matching and visit duration are deferred. Existing line-based run history stays available in diagnostics and visit review. Integrations that still use the earlier workflow can explicitly request `mode: "line-crossing"`.

## Workspace diagnostics

Everyone signed in to a recording’s workspace can inspect the original or normalized video, sampled person boxes, confidence, tracks and their decisions, processing stages, and counted passages. Organization membership scopes footage access. A platform administrator can inspect multiple workspaces. Uploading, reprocessing, and editing still use their existing permissions. The selected job version and attempt determine the displayed samples.

## Accuracy target

Use at least 90% passage-level F1 for entry and exit separately on held-out, labeled door footage. A match requires the same direction and a timestamp within one second, with one prediction per label. Extra predictions and missing passages both lower the score. The benchmark requires ground truth for both directions. Its sample set should include straight approaches, lower-left and lower-right passages, empty clips, stationary people, simultaneous passages, brief occlusions, and footage that cuts off an approach or departure. Score person-box misses and track switches separately when frame-level boxes and track IDs are labeled.

Representative labeled footage is still needed to verify the target. Production support roles, auditing, clip limits, diagnostic retention, and recovery expectations are deferred for this proof of concept.
