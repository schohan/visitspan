# Visitspan

Organization platform for Visitspan. One shared MongoDB database. Every tenant query filters `organizationId`. A user belongs to one organization.

Two apps share that database. [The control plane](apps/control-plane/) is the Astro app for sessions, organizations, recording uploads, and results. [The execution plane](apps/execution-plane/) contains the Python worker and its private FastAPI service. Astro queues `processingJobs` in MongoDB, and the worker claims them and writes the results. See the [processing architecture](docs/architecture/processing-plane.md).

## Table of Contents

- [Local](#local)
- [Make a change](#make-a-change)
- [Execution plane](#execution-plane)
- [Deploy to a server](#deploy-to-a-server)
- [Production entry points](#production-entry-points)
- [Install the detector and process a recording](#install-the-detector-and-process-a-recording)
- [Video processing](#video-processing)
- [Door-count accuracy](#door-count-accuracy)
- [Public site and plans](#public-site-and-plans)
- [Reporting chat](#reporting-chat)
  - [WhatsApp pilot setup](#whatsapp-pilot-setup)
  - [Local WhatsApp testing with Whap](#local-whatsapp-testing-with-whap)
- [Checks](#checks)
- [Scale triggers](#scale-triggers)

## Local

1. Copy `apps/control-plane/.env.example` to `apps/control-plane/.env` and set `MONGODB_URI`, `BETTER_AUTH_SECRET`, `BOOTSTRAP_ADMIN_EMAIL`, and `BOOTSTRAP_ADMIN_PASSWORD`.
2. Copy `apps/execution-plane/.env.example` to `apps/execution-plane/.env`. Use the same `MONGODB_URI` and `MONGODB_DB`, and set `PROCESSING_SERVICE_TOKEN`.
3. `pnpm install`
4. `pnpm initdb` creates the indexes, roles and one superadmin with the bootstrap email and password. Running it again changes nothing. Sign in with that account and use Platform in the navigation to manage tenants and users. Changing the bootstrap email later has no effect: use `pnpm superadmin add EMAIL` to make another existing account a superadmin.
5. `./run` starts the web app and Python worker together. If the web app is already running, start the worker separately as shown below.

Run the examples in this README from the repository root. Each app reads the `.env` in its own directory. Relative `data/` paths still resolve from the repository root in a local checkout. When the apps are deployed separately, set `VIDEO_STORAGE_DIR` and `VIDEO_ARTIFACT_DIR` to the same absolute paths in both files.

Database changes are numbered migrations. `pnpm db:status` shows which have run, and `pnpm db:migrate` runs the rest. See [database migrations](docs/migrations.md).

`GET /api/health` returns 200 while the web app is running. `GET /api/ready` returns 200 only when MongoDB answers and every migration has been applied. Neither needs a session.

Anyone can create an account and an organization. Set `VISITSPAN_SIGNUP=invite` in the web app's `.env` to allow only invited people.

## Make a change

Changes reach `main` through a pull request that passes CI. The project's rules are in [AGENTS.md](AGENTS.md).

```sh
git switch -c my-change           # start a branch
git status                        # see what changed
git add <files>                   # stage only the files you mean
git commit -m "Say what changed"
git push -u origin HEAD
gh pr create --fill               # open the pull request
```

## Execution plane

Set `PROCESSING_SERVICE_TOKEN` in `apps/execution-plane/.env` for the private API. Set `VIDEO_DETECTOR=scripted-crossing` there only for the scripted demo worker.

1. `uv sync --project apps/execution-plane --locked --extra dev`
2. `uv run --project apps/execution-plane uvicorn visitspan_processing.api:app --host 127.0.0.1 --port 8000`
3. `uv run --project apps/execution-plane python -m visitspan_processing.worker`

The API binds to localhost and rejects control routes without `Authorization: Bearer $PROCESSING_SERVICE_TOKEN`. The worker claims queued `processingJobs` and polls for new jobs. Set `WORKER_ONCE=1` to run once. A video job does not run inside an HTTP request.

## Deploy to a server

The supported way to run VisitSpan in production is one Docker host, installed and operated over SSH. The Compose stack runs MongoDB, the control plane, the execution plane (private API and worker), an optional WhatsApp reporting worker, and an optional Caddy proxy for HTTPS. CI builds the two images from `main` and pushes them to a registry, and the server pulls the exact commit you name.

Everything lives in one folder in the SSH user's home directory, and one command, `visitspan`, does the day-to-day work:

```text
~/visitspan/
├── .env      settings and secrets (outside the git checkout)
├── app/      this repository
├── data/     recordings, artifacts, models, MongoDB files, backups, logs
└── bin/visitspan
```

```sh
mkdir -p ~/visitspan && git clone <your-repo-url> ~/visitspan/app && cd ~/visitspan/app
BETTER_AUTH_URL=https://visitspan.example.com \
  infra/scripts/initial-setup.sh --env production --admin-email you@example.com --proxy caddy
# fill in the registry and email settings in ~/visitspan/.env, then:

visitspan status          # health, disk use, recent releases
visitspan deploy COMMIT   # back up, pull, migrate, replace, check, prune
visitspan rollback        # run the previous release again
visitspan backup          # database archive, copied off the machine
visitspan logs cp -f      # follow the control plane
visitspan ports           # port and interface of each service
visitspan ports set cp=3100 api=8100 db=27117 --apply   # change ports
```

Ports are not hard-coded anywhere: the control plane (default 3000), execution API (8000), and MongoDB (27017) are three settings in one block of `~/visitspan/.env`. Choose them at install time with `--cp-port`, `--api-port`, and `--db-port`, or change them later with `visitspan ports set`, which validates them and keeps `BETTER_AUTH_URL` in step. The `pnpm dev` and `uvicorn` commands above are local development and use their own ports.

Setup also installs cron jobs for a nightly backup, a five-minute health check that alerts through a webhook, and a weekly image prune. Set `BACKUP_REMOTE` and `ALERT_WEBHOOK_URL` in `~/visitspan/.env` afterward, then run `visitspan restart`.

The [infrastructure guide](infra/README.md) covers the Docker services, mounts, ports, scripts, an operations cheat sheet, and troubleshooting. Step-by-step playbooks: [prepare the host](infra/playbook/prepare-host.md), [first install](infra/playbook/first-install.md), [release and rollback](infra/playbook/release.md), [operate](infra/playbook/operate.md), and [reset a non-production environment](infra/playbook/reset-non-production.md). Every script flag is in [`infra/scripts/SCRIPTS.md`](infra/scripts/SCRIPTS.md).

## Production entry points

The Docker host above uses these same entry points inside its containers. Use the commands below only if you deploy the two apps yourself, outside Docker.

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

## Video processing

A superadmin opens **Video processing** from **Jobs**, or at `/app/admin/processing` with the ID of a recording or job. The page explains where a recording stopped and what to do, and shows its stages, input, settings, checks, uncounted people and log lines. **Count again** adds a run, and two runs can be compared.

The footage, with sampled boxes, confidence, track IDs and movement trails, needs an assumed role in the tenant. **Open footage** assumes the Viewer role and records the reason. Customers see the footage, entries and exits on the Dashboard and under **Review recording**, without processing details.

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

## Account email and upload notifications

Email defaults to off. To enable delivery, configure the control plane environment with a verified Resend sender in `VISITSPAN_EMAIL_FROM`, its server-side `RESEND_API_KEY`, and the public HTTPS origin in `BETTER_AUTH_URL`. Set `VISITSPAN_EMAIL_ENABLED=true` and restart the control plane. Do not put credentials in the public site configuration.

To keep development and test email off the internet, send it to a local server that accepts Resend's `POST /emails` request:

```dotenv
VISITSPAN_EMAIL_ENABLED=true
VISITSPAN_EMAIL_API_URL=http://localhost:8025
VISITSPAN_EMAIL_FROM=Visitspan <dev@visitspan.test>
```

`RESEND_API_KEY` is optional with such a server in development and staging. When `VISITSPAN_EMAIL_API_URL` is empty, email goes to Resend. Production accepts only an https address and always needs a key.

Every email uses the layout in `apps/control-plane/src/lib/mail-template.ts` and carries a plain text copy.

Use a staging inbox first. Check the bootstrap administrator address and ensure existing users can receive mail before requiring verification. An unverified user receives a fresh link after signing in with the correct password. Verification and password recovery links expire after one hour. The account page supports password changes and signing out even without mail.

Invitations are emailed too. On the Members page an administrator can send a pending one again. When email is off or fails, they copy the link and send it themselves.

In Folder sync, the verified connection owner can choose an alert interval and enable overdue emails. Every 15 minutes the control plane checks for missing uploads, rechecks access and sends one notice per gap. A new recording starts the next interval. Delivery failures retry on the next check. Daily traffic is in Reports.

Live checkout is unavailable. See the [hotel release review and Stripe sandbox guide](docs/hotel-launch.md) for test billing and release gates. Leave the placeholder flag on to hide sample prices. The admin page at `/app/admin/plans` shows readiness and checks configured plan limits.

## Public site and plans

The landing page (`/`) and pricing page (`/pricing`) are written from three JSON files in `apps/control-plane/config/`:

| File | Controls |
| --- | --- |
| `site.json` | Hero, places, features (`available`, or `coming-soon`, shown as Planned), how it works, privacy, FAQ, call to action, footer |
| `plans.json` | Sample prices for each plan and currency, used until a superadmin saves pricing |
| `legal.json` | Company details and the legal pages: Terms of Service (`/terms`), Privacy Policy (`/privacy`), Cookie Notice (`/cookies`). Pages with `"footer": true` are linked in the site footer. |

Edit a file and save. The server reads it again on the next request, so there is no rebuild or restart. A file with a mistake is rejected as a whole: the last good version keeps serving and the problems are logged and listed on `/app/admin/plans`, which only a superadmin can open. `GET /api/admin/site-config` returns the same report.

Claim only what works. `src/test/public-site.test.ts` names the test behind each feature, place, highlight, privacy point and plan feature, and fails when a new one has none. It checks the files in the repository, not a copy edited on a server.

The page addresses for search engines (`/sitemap.xml`, `/robots.txt` and the canonical links) use `BETTER_AUTH_URL`. Staging asks search engines to stay away. While `VISITSPAN_SIGNUP=invite`, the buttons that offer an account lead to `/contact`. `public/social.png` is the picture shown when someone shares a link. It is a screenshot of the home page, so replace it when the headline changes.

`legal.json` ships as a draft that a lawyer has not reviewed. Fill in the `company` block (`{{name}}`, `{{email}}` and the other tokens in the text come from it), have the text reviewed, then set `"draft": false` to remove the notice. The sign-up form links to `/terms` and `/privacy`, so keep pages with those slugs. `/contact` uses the addresses in `site.json` and `legal.json`.

A superadmin sets the real prices at `/app/admin/pricing`: the currencies, a monthly and a yearly price for each plan in each currency, and what each card says. The first save is stored in the database and replaces `plans.json` from then on. Prices are not converted between currencies. Plan ids `free`, `team`, `platform`, and `enterprise` match the tiers the app enforces, and saved pricing always shows the enforced seat and team limits.

Superadmins create discount codes at `/app/admin/discounts`, with a percentage, a number of uses and optionally a last day. An organization administrator enters a code in Billing. Each organization can use a code once, and the code stops working after its last use. The discount applies to the organization's first Stripe checkout. Live checkout is still off, so no one is charged and no discount is taken yet.

On a server, Compose mounts `~/visitspan/data/site-config/` as `SITE_CONFIG_DIR`, so edits survive a deploy. Copy `site.json`, `plans.json`, or `legal.json` from `apps/control-plane/config/` into that folder and edit the copy. A file that is not there falls back to the one in the image. Locally, edit `apps/control-plane/config/` directly, or set `SITE_CONFIG_DIR`.

## Reporting chat

Open **Reports** in a workspace with the Analytics permission. Try “How many people entered or exited on 10 Oct?” or “How many visits lasted more than 2 hours since yesterday?” The assistant asks for missing required information. The selected timezone controls which local dates are queried, and reporting uses UTC bounds internally. Entry and exit totals are observed crossings. Duration counts use completed correlated visits that ended in the requested period. Door-count-only processing supplies movement data. Replies identify incomplete coverage when some inputs have yet to be processed or footage is missing.

Common English questions work with the built-in interpreter. Set `REPORTING_OPENAI_API_KEY` and `REPORTING_OPENAI_MODEL` to enable model interpretation in web chat. The model receives the question and the field being clarified. It returns structured filters for server validation. Report counts are rendered from database results. `REPORTING_AI_MONTHLY_REQUESTS` (default 1000) limits how many questions reach the model each calendar month, for the whole server. After that, questions use the built-in interpreter until the next month. A question is at most 1,000 characters and an answer at most 500 tokens, so the limit also bounds the cost. Set a budget at the AI provider too.

### WhatsApp pilot setup

1. Configure the `REPORTING_WHATSAPP_*` values in the control plane and worker environments. Use the Meta business phone number ID and the public number in international digits. Set `REPORTING_WHATSAPP_ORGS` to the comma-separated VisitSpan organization IDs participating in the pilot. Generate a dedicated 32-byte hex storage key with `openssl rand -hex 32`.
2. In Meta, configure the public HTTPS callback `/api/webhooks/whatsapp` and subscribe to the `messages` field. Set the matching verification token and app secret, an access token with message permissions, and the Graph API version for the configured business number. [Meta WhatsApp webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview)
3. Start the Astro app and run `pnpm reporting-worker` as a separate process against the same MongoDB database. Keep the worker running to process inbound turns and send replies. On the [Docker host](#deploy-to-a-server) the `reporting-worker` service starts by itself once all `REPORTING_WHATSAPP_*` values in `~/visitspan/.env` are complete. Edit the file, then run `visitspan restart`.
4. In **Reports**, opt in, generate a one-time link code, and send the prefilled message to the business number. Wait for the confirmation before asking a report question. The workspace provides link status and an unlink control.

The WhatsApp adapter sends text replies within the user’s service window. Set `REPORTING_WHATSAPP_MODEL_ENABLED=1` only when the model provider is approved to process WhatsApp question text for the intended deployment. The built-in interpreter is the default on WhatsApp. [Meta service messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)

### Local WhatsApp testing with Whap

Set these values in `apps/control-plane/.env`. Use the same settings for the web server and reporting worker.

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

Restart VisitSpan and start `pnpm reporting-worker`. In **Reports**, generate a link code under **WhatsApp simulator (Whap)**. Send it in Whap from 621234567890 to 621234567891, wait for confirmation, then ask a reporting question. If Whap returns 400 from `POST /mock/simulate-message`, check `GET /mock/config` for an active mapping or fallback URL. [Whap webhook configuration](https://github.com/fdarian/whap#webhook-urls)

## Checks

`./check` runs the type check, tests, production build, Python lint and tests, and script checks. CI runs the same commands on every pull request, plus the image builds and the secret and dependency scans. `./check all` runs everything. The first lines of [`check`](check) list each part.

- Install `mongod`, `ffmpeg`, `uv`, and Docker to run every check locally.
- **Dependency scan:** it fails on any known vulnerability that is not in [`osv-scanner.toml`](osv-scanner.toml). Upgrade the package, or add an entry with a reason and an expiry date.
- **Secret scan:** it fails on anything in the git history that looks like a credential. Replace a real credential at once. If it is not a secret, add its fingerprint to [`.gitleaksignore`](.gitleaksignore) with the reason.
- **Browser journeys:** `./check browser` runs the main journeys in a browser against the built app, the real worker and a throwaway database. Only the person detector is replaced. Run `pnpm --filter @visitspan/control-plane exec playwright install chromium` once, or set `PLAYWRIGHT_CHANNEL=chrome` to use the Chrome on your machine. It needs `ffmpeg` and the worker's `counting` extra.

## Scale triggers

Do not add the machinery in a row until its trigger is true.

| Trigger | What changes |
| --- | --- |
| More than one Astro instance, or rate limits must match across instances | Redis behind `consume(key, limit, window)`, HTTPS load balancing. Until then the in-process limiter is per process. Video jobs already survive a restart in `processingJobs`. The Python worker is the process that claims them. On the Docker host, `visitspan compose up -d --scale execution-worker=2` adds workers without a new machine. |
| A measured hot collection, written down with the measurement | Shard that collection by `organizationId` only. |
| An operator needs a trace backend | OpenTelemetry export. Until then the request id in logs and `x-request-id` is enough. |

Still one shared database. Authenticated `/app` and `/api` responses stay uncached. Secrets stay in the environment.
