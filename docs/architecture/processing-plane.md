# Processing plane

VisitSpan has two planes in this repository.

The Astro app in `apps/control-plane/` owns sessions, organizations, billing, and the screens people use. When a customer asks for a recording to be processed, Astro registers the `videoFiles` document and inserts a `processingJobs` document with `status: queued`. It reads `personEvents` and `visits` back for review. It probes uploaded recordings, while the execution plane runs the video pipeline.

The execution plane is a Python app in `apps/execution-plane/`. Its worker claims queued jobs and writes `frameIndex`, `tracks`, `crossings`, `personEvents`, and `visits`. Its private FastAPI service handles health checks and job inspection.

`apps/control-plane/src/lib/features/video-processing/` remains the reference for document shape, indexes, and stage order. The Python worker owns execution. `run.ts` runs the same stages in the tests, as the reference.

## Ingestion and inference

Ingestion and inference are separate module groups. Ingestion prepares a recording and does not load a detector. Inference reads that preparation and writes tracks, events, and visits. It does not open a video source or call ffprobe. The handoff is `videoFiles`, `processingJobs`, and `frameIndex`.

`queueVideoJobs` inserts one job per stage. A stage stays `blocked` until the previous stage completes.

| Module | Group | Job kind | Code |
| --- | --- | --- | --- |
| Video Source Connector | Ingestion |  | Upload uses `saveAndRegisterVideo`. Folder and NVR export use `ingestRecordings`. Each one writes the same `videoFiles` document. |
| File Discovery | Ingestion |  | `discoverRecordings` lists video files and accepts one only after its size has stopped changing. Metadata runs after that. |
| Video Metadata | Ingestion |  | `probeVideo` reads codec, duration, resolution, frame rate, rotation, and creation time with ffprobe. |
| Video Normalization | Ingestion | `normalize` | When the codec is unsupported, the picture is rotated, or the container has no creation time, this job transcodes or remuxes and writes `normalizedKey`. Segment jobs stay blocked until it finishes. |
| Segment Manager | Ingestion |  | `segmentWindows` creates the extract and inference windows. Inference reads `segmentStartSeconds` and `segmentEndSeconds`. |
| Frame Extractor | Ingestion | `extract` | `sample_video` writes `frameIndex`. This is the only stage that calls ffmpeg for frames. |
| AI Pipeline Engine | Inference | `video` | Reads `frameIndex` for its segment and runs the detector, tracker, and face slot. It does not call ffmpeg. |
| Event Consolidator | Inference | `consolidate` | Merges overlapping tracks, emits one crossing for one passage, and drops duplicate events. It does not create visits. |
| Visit Correlation | Inference | `correlate` | `correlate_visits` matches an entrance to an exit that shares a person or link key. A missing time stays null. |
| Review Engine | Inference | `review` | Writes `reviewFindings` for uncertain matches and missing entrance or exit events. It does not change `visits` or write proposals. |

## Cloud MVP decisions

MongoDB is the system of record. Every tenant-owned document carries `organizationId`. PostgreSQL, RabbitMQ, and a separate customer API are not part of this milestone.

`processingJobs` is the queue. The worker claims the oldest `queued` document. A second queue waits until that claim is the measured bottleneck. Jobs with `status: blocked` are consolidation jobs waiting for their segment jobs.

`VIDEO_STORAGE_DIR` is the file store. Browser uploads are written there, and `videoFiles.storageKey` is the absolute path the worker opens. An object-storage adapter can replace that directory later without changing the job document.

The worker polls until the process stops. Set `WORKER_ONCE=1` to claim the current queue and exit. That is the path the tests use. `WORKER_POLL_SECONDS` is the wait between empty claims. The default poll is 2 seconds.

A job stores a pipeline snapshot: sampling FPS, segment length, overlap, detector providers, tracker, and whether identity is enabled. Later edits to the live pipeline do not change a job that has already been queued.

Identity stages run only when that snapshot has `identityEnabled: true`. The control plane copies the organization flag `settings.biometricProcessing` into the snapshot at queue time. Face embeddings are written only when `apps/execution-plane/src/visitspan_processing/models/registry.json` marks a recognition model commercially usable and the weight file is present.

The worker refuses a provider whose registry entry is not commercially usable. ONNX Runtime stays in the optional `onnx` extra. CI uses the scripted detectors and does not download weights.

## Deployment layout

The control plane builds as an Astro standalone Node server. The execution plane installs from its own Python project and lockfile and runs the worker and private API as separate processes. Both deployments use the same MongoDB database. Mount shared storage at matching absolute paths so both can open the recording and artifact paths stored in MongoDB. See the [production entry points](../../README.md#production-entry-points).

## Handoff

The handoff is the `processingJobs` document. Its `requestId` is the web request that queued it, and the worker repeats it on its log lines. Astro calls `createProcessingJob`. The Python worker claims it with one atomic update: the oldest job that is `queued`, or `running` with an expired lease.

A claim sets `status: running`, `startedAt`, a new `leaseId` and `leaseUntil`, and adds one to `attempt` and `claims`. The worker renews the lease in the background. It writes results only while its `leaseId` is still on the job, so a worker that was paused or cut off cannot overwrite the worker that replaced it.

A claim also records `worker` (host and process). `diagnosticsStage` is the stage of the current try and `stageTimes.<stage>` is when it began. Both are cleared when the job is claimed, handed back or queued again. Jobs from before December 2026 have no times.

- A worker that crashes stops renewing. After two minutes another worker takes the job.
- After three starts without finishing, the job fails and its partial results are removed. `claims` counts these. It returns to 0 when a person asks for the recording to be processed again.
- A superadmin can queue one failed job again at `/app/admin/jobs`. That also returns `claims` to 0. It is refused when a newer run of the same recording exists, because the first run to finish becomes `active`.
- While it has no job, a worker writes the time to `workerHeartbeats` twice a minute. The health page reads that and the lease.
- A worker that is asked to stop removes partial results, puts the job back as `queued` and does not use up a start.

Both planes use one MongoDB database and the field names already stored: camelCase, `organizationId` on every tenant-owned document. Collection names are `videoFiles`, `processingJobs`, `frameIndex`, `tracks`, `crossings`, `personEvents`, `visits`.

Idempotency stays on the unique index `(organizationId, videoFileId, pipelineVersion, segmentIndex)`. A repeat request returns the existing job. A new pipeline version inserts a new job and new derived documents. The first completed job for a file and segment becomes `active`. Later completions stay inactive until `activateProcessingJob`.

FastAPI does not sit on that path. The browser never calls it. It serves private control routes: health, job inspection, and later pipeline catalog. An internal token in `PROCESSING_SERVICE_TOKEN` guards those routes. The worker uses the database credential and does not expose HTTP.

Add `POST /internal/jobs` only when the processing service must accept work from a caller that cannot write MongoDB. That route would insert the same document Astro inserts today.

## Processes

Two processes, one package:

| Process | Command | Work |
| --- | --- | --- |
| API | `uvicorn visitspan_processing.api:app` | Short requests. Health and control. |
| Worker | `python -m visitspan_processing.worker` | One job at a time. Sample frames, run providers, write derived documents. |

A video job never runs inside a request. Scale by running more worker processes. Redis, Celery, and a second queue wait until the MongoDB claim is the measured bottleneck. Jobs survive a restart because they live in `processingJobs` and their lease expires.

## Package

```text
apps/execution-plane/
  pyproject.toml
  uv.lock
  src/visitspan_processing/
    api.py
    worker.py
    config.py
    db.py
    jobs.py
    ingestion/
      discover.py
      metadata.py
    inference/
      consolidate.py
      review_engine.py
    pipeline/
      run.py
      frames.py
      tracks.py
      crossings.py
      events.py
      visits.py
    providers/
      base.py
      scripted.py
    models/
      registry.json
    agents/
      review.py
  tests/
```

The execution plane uses uv, Python 3.12, Pydantic v2, pydantic-settings, PyMongo, FastAPI, pytest, and ruff. In a local checkout the control plane reads `apps/control-plane/.env` and the execution plane reads `apps/execution-plane/.env`. Both default to paths under the root `data/` directory.

Base install stays free of model weights. GPU and ONNX dependencies belong in an optional extra, installed on the worker image that runs inference.

The first provider is a scripted detector with the same boxes as `scriptedDetector` in TypeScript, so both pipelines can be compared on one fixture. RT-DETR or a licensed YOLO model implements the same provider protocol after that parity test passes.

## Stage providers and review agents

Frame processing is a fixed pipeline for a `pipelineVersion`: normalize, extract frames, detect, associate tracks, consolidate events, correlate visits, then list review findings. Each capability is a provider with a name, model version, and one method. The runner records `detectorName` and `detectorVersion` on the job. Parallel, fallback, and ensemble strategies are runner policies. They stay deterministic for a given job document.

The review job writes `reviewFindings` and does not change visits. Proposal agents under `agents/` run after that, and only for visits the pipeline marked for review. An agent may read the job summary and write a proposal. It does not change `visits`, `personEvents`, or `personId`. A person accepts or rejects the proposal in the Astro app. The organization flag that enables the agent is off until that review screen exists.

Keep the agent off the frame loop. A pipeline version must replay to the same derived documents. A tool-calling loop that picks models per frame breaks that.

Use one agent stack for the review module when it is built. Pydantic AI or Google ADK both fit a FastAPI process. Pick one, and keep its tools to `get_job`, `list_review_visits`, and `propose_correction`.

## Acceptance

The Python worker is ready to own execution when:

1. It claims a job Astro inserted and finishes `completed` or `failed`.
2. The scripted-crossing fixture produces the same track, crossing, event, and visit counts as `apps/control-plane/src/lib/features/video-processing/pipeline.test.ts`.
3. A failed attempt deletes that job's derived documents and leaves other pipeline versions in place.
4. Only the worker holding the lease can finish a job.
5. `/health` returns 200 when MongoDB answers.
6. Control routes reject a missing or wrong `PROCESSING_SERVICE_TOKEN`.
