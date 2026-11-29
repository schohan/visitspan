# Visitspan

Organization platform for Visitspan. One shared MongoDB database. Every tenant query filters `organizationId`. A user belongs to one organization.

Two apps share that database. [The control plane](apps/control-plane/) is the Astro app for sessions, organizations, recording uploads, and results. [The execution plane](apps/execution-plane/) contains the Python worker and its private FastAPI service. Astro queues `processingJobs` in MongoDB, and the worker claims them and writes the results. See the [processing architecture](docs/architecture/processing-plane.md).

`docs/features/example/` and `apps/control-plane/src/lib/features/example/` are a mock feature folder with no collection and no routes. See `docs/platform-brief.md`.

## Local

1. Copy `.env.example` to `.env` and set `MONGODB_URI`, `BETTER_AUTH_SECRET`, `BOOTSTRAP_ADMIN_EMAIL`, and `BOOTSTRAP_ADMIN_PASSWORD`.
2. `pnpm install`
3. `pnpm seed`
4. `./run` starts the web app and Python worker together. If the web app is already running, start the worker separately as shown below.

Run the examples in this README from the repository root. Both apps use the root `.env` and `data/` defaults in the checkout.

`GET /api/health` does not need a session. It returns 200 when MongoDB answers and a non-200 status when it does not.

`pnpm worker` connects, finds no job, and exits 0. It does not serve HTTP. Leave `VIDEO_PROCESSING` unset. The Python worker owns execution.

## Execution plane

Set `PROCESSING_SERVICE_TOKEN` for the private API. Set `VIDEO_DETECTOR=scripted-crossing` only for the scripted demo worker.

1. `uv sync --project apps/execution-plane --locked --extra dev`
2. `uv run --project apps/execution-plane uvicorn visitspan_processing.api:app --host 127.0.0.1 --port 8000`
3. `uv run --project apps/execution-plane python -m visitspan_processing.worker`

The API binds to localhost and rejects control routes without `Authorization: Bearer $PROCESSING_SERVICE_TOKEN`. The worker claims queued `processingJobs` and polls for new jobs. Set `WORKER_ONCE=1` to run once. A video job does not run inside an HTTP request.

## Production entry points

- **Control plane.** Install with `pnpm --filter @visitspan/control-plane install --frozen-lockfile`, build with `pnpm --filter @visitspan/control-plane build`, and start with `pnpm --filter @visitspan/control-plane start`. The build lives in `apps/control-plane/dist/`.
- **Execution plane.** Install the worker with `uv sync --project apps/execution-plane --locked --extra counting`, then run `uv run --project apps/execution-plane --locked --extra counting python -m visitspan_processing.worker`. Start the private API as its own process using the Uvicorn command above. Set `VIDEO_COUNT_MODEL` to the installed model path and make `ffmpeg` and `ffprobe` available where used.

Both deployments need access to the same MongoDB database. Recordings and generated media use filesystem paths stored in MongoDB. Mount the shared storage at the same absolute paths in each deployment and set `VIDEO_STORAGE_DIR` and `VIDEO_ARTIFACT_DIR` to those paths.

## Install the detector and process a recording

Install the counting extra and the [Apache-licensed OpenCV Zoo YOLOX model](https://github.com/opencv/opencv_zoo/tree/main/models/object_detection_yolox) on the Python worker host.

```sh
uv sync --project apps/execution-plane --extra counting
mkdir -p data/models
curl -fL https://huggingface.co/opencv/opencv_zoo/resolve/main/models/object_detection_yolox/object_detection_yolox_2022nov.onnx -o data/models/yolox.onnx
shasum -a 256 data/models/yolox.onnx
uv run --project apps/execution-plane --extra counting python -m visitspan_processing.worker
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
uv run --project apps/execution-plane --extra counting python -m visitspan_processing.benchmark_door path/to/manifest.json
```

The tool reports matches, misses, and false positives. It requires at least 0.90 passage F1 for each direction, using a one-second matching tolerance. See the [video-processing specification](apps/control-plane/src/lib/features/video-processing/SPEC.md) for evaluation and scope.

## Checks

- Control plane uses `pnpm typecheck` and `pnpm test`.
- Execution plane uses `uv run --project apps/execution-plane --locked --extra dev pytest apps/execution-plane/tests`. Install `mongod` and `ffmpeg` to run the full suite.

## Scale triggers

Do not add the machinery in a row until its trigger is true.

| Trigger | What changes |
| --- | --- |
| More than one Astro instance, or rate limits must match across instances | Redis behind `consume(key, limit, window)`, HTTPS load balancing. Until then the in-process limiter is per process. Video jobs already survive a restart in `processingJobs`. The Python worker is the process that claims them. |
| A measured hot collection, written down with the measurement | Shard that collection by `organizationId` only. |
| An operator needs a trace backend | OpenTelemetry export. Until then the request id in logs and `x-request-id` is enough. |

Still one shared database. Authenticated `/app` and `/api` responses stay uncached. Secrets stay in the environment.
