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

## Reporting chat

Open **Reporting chat** in a workspace with the Analytics permission. Try “How many people entered or exited on 10 Oct?” or “How many visits lasted more than 2 hours since yesterday?” The assistant asks for missing required information. The selected timezone controls which local dates are queried, and reporting uses UTC bounds internally. Entry and exit totals are observed crossings. Duration counts use completed correlated visits that ended in the requested period. Door-count-only processing supplies movement data. Replies identify incomplete coverage when some inputs have yet to be processed or footage is missing.

Common English questions work with the built-in interpreter. Set `REPORTING_OPENAI_API_KEY` and `REPORTING_OPENAI_MODEL` to enable model interpretation in web chat. The model receives the question and the field being clarified. It returns structured filters for server validation. Report counts are rendered from database results.

### WhatsApp pilot setup

1. Configure the `REPORTING_WHATSAPP_*` values in the control plane and worker environments. Use the Meta business phone number ID and the public number in international digits. Set `REPORTING_WHATSAPP_ORGS` to the comma-separated VisitSpan organization IDs participating in the pilot. Generate a dedicated 32-byte hex storage key with `openssl rand -hex 32`.
2. In Meta, configure the public HTTPS callback `/api/webhooks/whatsapp` and subscribe to the `messages` field. Set the matching verification token and app secret, an access token with message permissions, and the Graph API version for the configured business number. [Meta WhatsApp webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview)
3. Start the Astro app and run `pnpm reporting-worker` as a separate process against the same MongoDB database. Keep the worker running to process inbound turns and send replies.
4. In **Reporting chat**, opt in, generate a one-time link code, and send the prefilled message to the business number. Wait for the confirmation before asking a report question. The workspace provides link status and an unlink control.

The WhatsApp adapter sends text replies within the user’s service window. Set `REPORTING_WHATSAPP_MODEL_ENABLED=1` only when the model provider is approved to process WhatsApp question text for the intended deployment. The built-in interpreter is the default on WhatsApp. [Meta service messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)

### Local WhatsApp testing with Whap

Set these values in VisitSpan’s root `.env`. Use the same settings for the web server and reporting worker.

```dotenv
REPORTING_WHATSAPP_PROVIDER=whap
REPORTING_WHATSAPP_API_BASE_URL=http://localhost:3010
REPORTING_WHATSAPP_GRAPH_VERSION=v22.0
REPORTING_WHATSAPP_PHONE_ID=621234567891
REPORTING_WHATSAPP_ORGS=<VisitSpan organization ID>
REPORTING_WHATSAPP_APP_SECRET=visitspan-whap-local
REPORTING_WHATSAPP_STORAGE_KEY=<32-byte hex key from openssl rand -hex 32>
```

Whap uses the simulated recipient number as the phone ID. The settings above are sufficient for Whap. Set its webhook secret to the same value as VisitSpan’s app secret.

Restart Whap from its checkout with the test number mapped to VisitSpan. The destination number in the Whap conversation must match the phone ID above. Change the callback port if VisitSpan is listening elsewhere.

```sh
WEBHOOK_URL='621234567891:http://localhost:4321/api/webhooks/whatsapp' \
WEBHOOK_SECRET='visitspan-whap-local' \
bun whap server --port 3010
```

Restart VisitSpan and start `pnpm reporting-worker`. In **Reporting chat**, generate a link code under **WhatsApp simulator (Whap)**. Send it in Whap from 621234567890 to 621234567891, wait for confirmation, then ask a reporting question. If Whap returns 400 from `POST /mock/simulate-message`, check `GET /mock/config` for an active mapping or fallback URL. [Whap webhook configuration](https://github.com/fdarian/whap#webhook-urls)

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
