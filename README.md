# Visitspan

Organization platform for Visitspan. One shared MongoDB database. Every tenant query filters `organizationId`. A user belongs to one organization.

Two planes share that database. The Astro app in `src/` is the customer plane: sessions, organizations, and the screens that register a recording and read visits. The processing plane lives in `processing/` as a Python FastAPI service plus a worker. Astro inserts a queued `processingJobs` document. The worker claims it and writes the derived video chain. See `docs/architecture/processing-plane.md`.

`docs/features/example/` and `src/lib/features/example/` are a mock feature folder with no collection and no routes. See `docs/platform-brief.md`.

## Local

1. Copy `.env.example` to `.env` and set `MONGODB_URI`, `BETTER_AUTH_SECRET`, `BOOTSTRAP_ADMIN_EMAIL`, and `BOOTSTRAP_ADMIN_PASSWORD`.
2. `pnpm install`
3. `pnpm seed`
4. `./run` starts the web app and Python worker together. If the web app is already running, start the worker separately as shown below.

`GET /api/health` does not need a session. It returns 200 when MongoDB answers and a non-200 status when it does not.

`pnpm worker` connects, finds no job, and exits 0. It does not serve HTTP. Leave `VIDEO_PROCESSING` unset. The Python worker owns execution.

## Processing

The processing plane is `processing/`. It reads the same `.env` as the Astro app. Set `PROCESSING_SERVICE_TOKEN`. Set `VIDEO_DETECTOR=scripted-crossing` only for the scripted demo worker.

1. `uv sync --project processing --extra dev`
2. `uv run --project processing uvicorn visitspan_processing.api:app --host 127.0.0.1 --port 8000`
3. `uv run --project processing python -m visitspan_processing.worker`

The API binds to localhost and rejects control routes without `Authorization: Bearer $PROCESSING_SERVICE_TOKEN`. The worker claims queued `processingJobs` and polls for new jobs. Set `WORKER_ONCE=1` to run once. A video job does not run inside an HTTP request.

## Install the detector and process a recording

Install the counting extra and the [Apache-licensed OpenCV Zoo YOLOX model](https://github.com/opencv/opencv_zoo/tree/main/models/object_detection_yolox) on the Python worker host.

```sh
uv sync --project processing --extra counting
mkdir -p data/models
curl -fL https://huggingface.co/opencv/opencv_zoo/resolve/main/models/object_detection_yolox/object_detection_yolox_2022nov.onnx -o data/models/yolox.onnx
shasum -a 256 data/models/yolox.onnx
uv run --project processing --extra counting python -m visitspan_processing.worker
```

The model SHA-256 is `c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063`.
Set `VIDEO_COUNT_MODEL` if the model is stored elsewhere.

In **Recordings**, select a camera, choose a video, and click **Upload and count**. The recording shows **Entered** and **Left** as soon as its worker job completes. Use **Count people** on an existing recording or **Retry count** after a processing failure.

Use a fixed door camera facing the walking path. The worker follows anonymous people. It counts an entry when someone approaches and disappears at the bottom or a lower side of the image. It counts an exit when someone appears there and moves away. Include a little footage before and after each passage. The default upload and reprocessing flow works with a single camera and starts counting automatically.

## Processing diagnostics

Open **Processing diagnostics** from the workspace, or choose **Diagnostics** beside a recording. Every signed-in workspace member can watch its recordings and inspect sampled boxes, confidence, anonymous track IDs, movement trails, stage results, and seekable passage times. Runs from the earlier line-based workflow remain available for inspection. Use **Update count** in Recordings to run the current classifier on older counts.

## Door-count accuracy

To evaluate the 90% target, label complete door passages in a held-out set of clips. Create a JSON manifest with video paths relative to that file and timestamps in seconds from clip start. Use the moment the person disappears near the camera for **entry** and the first appearance near the camera for **exit**.

```json
[
  {"video": "approach.mp4", "passages": [{"direction": "entry", "time": 4.2}]},
  {"video": "departure.mp4", "passages": [{"direction": "exit", "time": 2.8}]},
  {"video": "empty.mp4", "passages": []}
]
```

```sh
uv run --project processing --extra counting python -m visitspan_processing.benchmark_door path/to/manifest.json
```

The tool reports matches, misses, and false positives. It requires at least 0.90 passage F1 for each direction, using a one-second matching tolerance. See the [video-processing specification](src/lib/features/video-processing/SPEC.md) for evaluation and scope.

## Checks

`pnpm typecheck` and `pnpm test`.

## Scale triggers

Do not add the machinery in a row until its trigger is true.

| Trigger | What changes |
| --- | --- |
| More than one Astro instance, or rate limits must match across instances | Redis behind `consume(key, limit, window)`, HTTPS load balancing. Until then the in-process limiter is per process. Video jobs already survive a restart in `processingJobs`. The Python worker is the process that claims them. |
| A measured hot collection, written down with the measurement | Shard that collection by `organizationId` only. |
| An operator needs a trace backend | OpenTelemetry export. Until then the request id in logs and `x-request-id` is enough. |

Still one shared database. Authenticated `/app` and `/api` responses stay uncached. Secrets stay in the environment.
