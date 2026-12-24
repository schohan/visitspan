# VisitSpan Infrastructure

Everything for running VisitSpan on a single Docker host that you reach over SSH: the Compose stack, the images, the operator command and its scripts, and the step-by-step playbooks. One operator should be able to install, release, back up, and recover from this folder alone.

## Table of Contents

- [Overview](#overview)
- [Quick start](#quick-start)
- [What is in this folder](#what-is-in-this-folder)
- [One folder, one command](#one-folder-one-command)
- [Docker](#docker)
  - [Services](#services)
  - [Images and tags](#images-and-tags)
  - [Mounts and paths](#mounts-and-paths)
  - [Ports and interfaces](#ports-and-interfaces)
  - [Networking](#networking)
  - [Runtime behavior](#runtime-behavior)
  - [Everyday Docker commands](#everyday-docker-commands)
  - [Scaling workers](#scaling-workers)
- [Scripts](#scripts)
  - [Command map](#command-map)
  - [How a release flows](#how-a-release-flows)
  - [Conventions](#conventions)
- [Operations cheat sheet](#operations-cheat-sheet)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [Playbooks](#playbooks)

## Overview

- One host runs the whole stack with Docker Compose: MongoDB, the Astro control plane, the Python execution plane (private API and worker), an optional WhatsApp reporting worker, and an optional Caddy HTTPS proxy.
- **CI builds the images** from `main` and pushes them to a registry. A server pulls the exact commit you release. Only development builds on the host. The scripts in [`scripts/`](scripts) run on the machine that hosts Docker, and SSH is how you reach it. None of them take a remote host argument.
- Everything an environment owns sits in **one folder** in the SSH user's home directory, so it can be copied, backed up, or deleted as a unit, and a second environment is a second folder.
- Every operator task is one command: `visitspan`.

## Quick start

On a new server, as the SSH user (details in [Prepare the host](playbook/prepare-host.md) and [First install](playbook/first-install.md)):

```bash
mkdir -p ~/visitspan
git clone <your-repo-url> ~/visitspan/app
cd ~/visitspan/app
BETTER_AUTH_URL=https://visitspan.example.com \
  infra/scripts/initial-setup.sh --env production --admin-email you@example.com --proxy caddy
# fill in the registry and email settings in ~/visitspan/.env, then:
visitspan deploy COMMIT
```

Afterward, from your laptop:

```bash
alias vs='ssh user@your-server ~/visitspan/bin/visitspan'
vs status            # health, disk, recent releases
vs deploy COMMIT     # ship that commit from main
vs rollback          # go back one release
vs backup            # database archive, copied off the machine
vs logs cp -f        # follow the control plane
vs ports             # which port each service uses
vs ports set cp=3100 api=8100 --apply   # change ports, in one place
```

## What is in this folder

```text
infra/
├── README.md                this file
├── docker/
│   ├── compose.yaml         the stack
│   ├── Caddyfile            HTTPS proxy config (PROXY=caddy)
│   ├── control-plane.Dockerfile
│   ├── execution-plane.Dockerfile
│   └── .env.example         documented template for ~/visitspan/.env
├── scripts/
│   ├── visitspan            the operator command (dispatches to the scripts below)
│   ├── SCRIPTS.md           every script, flag, and setting
│   └── *.sh                 deploy, backup, status, cron, ...
└── playbook/                step-by-step workflows
    ├── prepare-host.md  first-install.md  release.md  operate.md  reset-non-production.md
```

## One folder, one command

Everything VisitSpan owns lives under one folder in the SSH user's home directory:

```text
~/visitspan/
├── .env      settings and secrets, mode 600, outside the git checkout
├── app/      git checkout (scripts, compose file)
├── data/     video-storage/, video-artifacts/, models/, mongo/, backups/, logs/, releases.log
└── bin/
    └── visitspan   the command you run for everything
```

The folder is the parent of a checkout named `app`. Its name sets the Compose project name, so a second environment on the same host is a second folder such as `~/visitspan-dev` with its own ports. Copying or backing up the folder backs up the whole installation (stop MongoDB first, or use the archives, for a consistent database copy).

Every operation is `visitspan`. Run `visitspan help` for the list. Two ways to run it:

- From a laptop, with an alias so you type `vs status`:

  ```bash
  alias vs='ssh user@your-server ~/visitspan/bin/visitspan'
  alias vst='ssh -t user@your-server ~/visitspan/bin/visitspan'   # for commands that prompt
  vs status
  vs deploy COMMIT
  vs logs cp -f
  vst pass reset you@example.com
  ```

- On the server, after `ssh user@your-server`:

  ```bash
  ~/visitspan/bin/visitspan status
  ```

  Add `export PATH="$HOME/visitspan/bin:$PATH"` to the top of `~/.bashrc` (above any "return if not interactive" guard) and a plain `visitspan status` works in every session, including non-interactive ssh commands.

The playbooks use `visitspan ...` and assume that alias or PATH entry.

## Docker

The stack is defined in [`docker/compose.yaml`](docker/compose.yaml). Scripts always call Compose through `compose.sh` (`visitspan compose ...`), which sets the project directory, the env file, the host UID and GID, and the repository root. Plain `docker compose` from another directory will not find the right files.

### Services

| Service | Image | Profile | Purpose | Published port | Health check |
| --- | --- | --- | --- | --- | --- |
| `mongo` | `mongo:7.0.50` | always | Database for both planes. Runs as your user. | `MONGO_BIND:MONGO_PORT` (default `127.0.0.1:27017`) | `mongosh` ping |
| `control-plane` | `<project>-control-plane` | always | Astro server: sessions, organizations, uploads, results. | `CP_BIND:CP_PORT` (default `127.0.0.1:3000`) | `GET /api/ready` |
| `execution-api` | `<project>-execution-plane` | always | Private FastAPI service, token-protected. | `EXEC_API_BIND:EXEC_API_PORT` (default `127.0.0.1:8000`) | `GET /ready` with the service token |
| `execution-worker` | `<project>-execution-plane` | always | Claims `processingJobs` and writes results. | none | MongoDB ping |
| `reporting-worker` | `<project>-control-plane` | `reporting` | WhatsApp replies. Started only when `REPORTING_WHATSAPP_*` is complete. | none | process check |
| `seed` | `<project>-control-plane` | `setup` | One-shot bootstrap: migrations, platform roles, first superadmin. Runs as root, once per deploy. | none | none |
| `caddy` | `caddy:2.11.9` | `proxy` | HTTPS reverse proxy. Started only when `PROXY=caddy`. | `80`, `443`, `443/udp` | none |

`<project>` is `COMPOSE_PROJECT_NAME`, taken from the folder name.

Profile services are not started by a bare `compose up`. The scripts start them when their setting is on, and `status.sh` knows which services to expect.

### Images and tags

- **Control plane** ([Dockerfile](docker/control-plane.Dockerfile)): Node 24, pnpm, the Astro production build, `ffmpeg`, `curl`. It keeps the workspace install and source because the seed and the reporting worker are TypeScript entry points run with `tsx`.
- **Execution plane** ([Dockerfile](docker/execution-plane.Dockerfile)): `uv`, Python 3.12, the `counting` extra, `ffmpeg`, OpenCV system libraries. One image runs both the API and the worker. The YOLOX weights are **not** in the image; they are mounted from `data/models` so the checksum is verified on the host without a rebuild.
- **Tags.** Each image has `:current` (what runs), `:previous` (the release before it), and one tag per release (the first 12 characters of the commit; a development build of a modified tree adds `-dirty`). The release tags are what `visitspan rollback <release>` uses. `IMAGE_KEEP` (default 5) release tags are kept; older ones and build cache are pruned after each deploy.
- `deploy.sh` pulls the images. Compose itself never does (`pull_policy: never`).

### Mounts and paths

Inside the containers the media paths are always the same, because MongoDB stores them. They map to your data directory on the host:

| Host path | Container path | Used by |
| --- | --- | --- |
| `data/video-storage` | `/var/lib/visitspan/video-storage` | control plane, execution plane, reporting worker |
| `data/video-artifacts` | `/var/lib/visitspan/video-artifacts` | control plane, execution plane, reporting worker |
| `data/logs/app` | `/var/lib/visitspan/logs` | control plane, execution plane, reporting worker |
| `data/models` | `/var/lib/visitspan/models` (read-only) | execution plane |
| `data/mongo` | `/data/db` | MongoDB |
| `data/caddy/{data,config}` | `/caddy/{data,config}` | Caddy (certificates) |
| `docker/Caddyfile` | `/etc/caddy/Caddyfile` (read-only) | Caddy |

There are no named Docker volumes. Every byte of state is under `~/visitspan/data`. (The `mongo:7.0.50` image also creates an anonymous, empty volume for `/data/configdb`; it holds nothing this stack uses.)

### Ports and interfaces

Every port the stack publishes is set in **one block of `~/visitspan/.env`**. Nothing else in the repository, compose file, or scripts hard-codes them: the compose file, health checks, and Caddy proxy all read these settings.

| Service | Port | Interface | Default | One port means |
| --- | --- | --- | --- | --- |
| Control plane | `CP_PORT` | `CP_BIND` | `3000` on `127.0.0.1` | The server listens on it in its container, it is published on the host, and the health check and Caddy upstream use it |
| Execution API | `EXEC_API_PORT` | `EXEC_API_BIND` | `8000` on `127.0.0.1` | The same: uvicorn, the published port, and the health check |
| MongoDB | `MONGO_PORT` | `MONGO_BIND` | `27017` on `127.0.0.1` | Only the published host port. Inside the network MongoDB is always `mongo:27017`, so `MONGODB_URI` never changes |

The three ports must all differ, and none may be 80 or 443 when `PROXY=caddy`.

See what is configured:

```bash
visitspan ports
```

```text
SERVICE         INTERFACE    PORT   ADDRESS                            SETTINGS
Control plane   127.0.0.1    3000   http://127.0.0.1:3000/             CP_BIND, CP_PORT
Execution API   127.0.0.1    8000   http://127.0.0.1:8000/health       EXEC_API_BIND, EXEC_API_PORT
MongoDB         127.0.0.1    27017  mongodb://127.0.0.1:27017          MONGO_BIND, MONGO_PORT
```

Change them:

```bash
visitspan ports set cp=3100 api=8100 db=27117 --apply
visitspan ports set cp-bind=0.0.0.0 --apply      # also: api-bind=, db-bind=
```

`ports set` checks that each value is a valid port, that the three differ, and that any new port is free on the host (`--force` skips that last check). It edits only the ports block, keeps the file mode, and, when there is no proxy and `BETTER_AUTH_URL` is the usual `http://host:port` form, updates its port too. A custom origin is never rewritten. Without `--apply` the file is saved and the containers keep their old ports until `visitspan restart`. Editing the block by hand and running `visitspan restart` is equivalent.

Choose ports at install time with `--cp-port`, `--api-port`, and `--db-port` on `initial-setup.sh`. A second environment on the same host needs its own three ports.

What to know when you change them:

- **Control plane.** Anything that used the old port (a firewall rule, a reverse proxy you run yourself, bookmarks) must follow. Behind Caddy, nothing public changes, since operators use 443.
- **Execution API.** Nothing in the stack calls it over the network (the control plane and workers coordinate through MongoDB), so changing it affects only anything you run by hand against it. Requests need `Authorization: Bearer $PROCESSING_SERVICE_TOKEN`.
- **MongoDB.** Changing `MONGO_PORT` recreates the `mongo` container, so the database restarts briefly. Applications keep working because they use the internal address. Update any desktop client or tunnel you use to reach it.
- **Local development** (`pnpm dev`, the `uvicorn` command in the root README) is separate and keeps its own ports.

### Networking

- All services share one Compose network. They reach each other by service name: the applications use `mongo:27017`, Caddy forwards to `control-plane:<CP_PORT>`, and the private API is `execution-api:<EXEC_API_PORT>`. The control plane and the workers coordinate through MongoDB (`processingJobs`).
- Only `control-plane`, `execution-api`, and `mongo` (each on its configured interface, loopback by default) and `caddy` publish ports to the host.
- **MongoDB needs a sign-in.** The apps use the user `visitspan`, which can only read and write their own database. The scripts use `root`, and the apps never receive its password. Still keep `MONGO_BIND=127.0.0.1`. Docker publishes ports by editing `iptables`, so `ufw` rules do not protect them; the bind address does. The same goes for `EXEC_API_BIND`: it is token-protected, but there is no reason to expose it.
- With `PROXY=caddy`, keep `CP_BIND=127.0.0.1` so Caddy is the only public entry. Caddy gets and renews a Let's Encrypt certificate for the host in `BETTER_AUTH_URL`, which needs DNS pointing at the server and ports 80 and 443 open.

### Runtime behavior

- **Users.** The control plane, execution plane, MongoDB, and Caddy run as your UID and GID, so every file under `~/visitspan` belongs to you and needs no `sudo`. Only `seed` runs as root.
- **Restart.** Long-running services use `restart: unless-stopped`. They return after a reboot if the Docker daemon starts at boot (`sudo systemctl enable --now docker`).
- **Logs.** `json-file` driver, 20 MB per file, five files per service. Read them with `visitspan logs`. The web app, the video worker and the reporting worker keep the same amount again in `data/logs/app`, which the Logs page searches.
- **Env.** Every application container receives `~/visitspan/.env` through `env_file`. Compose interpolation (ports, paths, image names) reads the same file.
- **Init.** The application containers run with `init: true`, so signals are handled and zombie processes are reaped.

### Everyday Docker commands

`visitspan compose ...` is `docker compose` for this stack:

```bash
visitspan compose ps                                  # services and health
visitspan compose top                                 # processes
visitspan compose exec mongo mongosh -u visitspan --authenticationDatabase admin visitspan   # database shell; asks for MONGODB_APP_PASSWORD
visitspan compose exec control-plane sh               # shell in the web container
visitspan compose --profile reporting --profile proxy config   # rendered config, to check settings
docker stats                                          # live CPU and memory per container
docker system df                                      # image, container, and cache disk use
```

`visitspan logs [service]` takes short names: `cp`, `api`, `worker`, `reporting`, `db`, `proxy`.

### Scaling workers

Video jobs are claimed from MongoDB, so more workers means more recordings processed in parallel:

```bash
visitspan compose up -d --scale execution-worker=2
```

The scale is not stored anywhere. `visitspan deploy` and `visitspan restart` bring it back to one worker, so re-run the command afterward. Each worker is CPU-heavy while counting, so watch `docker stats` and the host's core count before adding more.

## Scripts

All scripts live in [`scripts/`](scripts), run from any directory, and find the checkout from their own location. Operators use `visitspan`; the scripts stay runnable on their own. Flags, defaults, and settings for each one are in [`scripts/SCRIPTS.md`](scripts/SCRIPTS.md).

### Command map

| You type | Script | What it does |
| --- | --- | --- |
| `visitspan setup --env NAME --admin-email E` | `initial-setup.sh` | First install: env file, folders, launcher, cron jobs. Development also starts |
| `visitspan deploy COMMIT` | `deploy.sh` | Backup, pull, migrate, check, replace containers, record the release, prune. Also the installer |
| `visitspan rollback [release]` | `deploy.sh --rollback` | Run images already on the host. No build, no database change |
| `visitspan restart` | `restart.sh` | Recreate the apps so they re-read `.env`. No build |
| `visitspan start` / `stop [--all]` | `restart.sh --no-recreate` / `stop.sh` | Start stopped containers / stop the apps (and MongoDB with `--all`) |
| `visitspan status [--check]` | `status.sh` | Health report. Exit 1 on any problem. `--check` is the silent cron form |
| `visitspan alert-test` | `alert-test.sh` | Send one test alert |
| `visitspan logs [svc] [-f]` | `compose.sh` | Container logs |
| `visitspan backup [--local-only]` | `backup.sh` → `backup-db.sh` | Database archive, then the off-host copy |
| `visitspan --env NAME restore --yes FILE` | `restore-db.sh` | Replace the database from an archive, also one from another environment |
| `visitspan --env NAME restore-files --yes` | `restore-files.sh` | Copy recordings back from `BACKUP_REMOTE` |
| `visitspan cron install\|show\|remove` | `cron.sh` | Nightly backup, 5-minute health check, weekly prune |
| `visitspan prune` | `prune.sh` | Remove old release images and build cache |
| `visitspan pass add\|reset EMAIL` | `pass.sh` | Create an account or reset a password (inside the container) |
| `visitspan superadmin list\|add\|remove [EMAIL]` | `superadmin.sh` | See or change who manages every tenant and user |
| `visitspan reset` | `reset-env.sh` | Wipe a `-dev` or `-test` environment |
| `visitspan ports [set ...]` | `ports.sh` | Show or change the ports and interfaces, all in one `.env` block |
| `visitspan compose ...` | `compose.sh` | `docker compose` for this stack |

Shared helpers (folder and env resolution, model download, image tagging, pruning, alerts) are in `lib.sh`.

### How a release flows

```text
visitspan deploy COMMIT
  check out COMMIT                   must be on main; refuses a dirty tree
  download/verify YOLOX model        once; checksum checked every time
  start MongoDB
  backup-db.sh                       pre-deploy archive (abort if it fails)
  tag :current -> :previous
  docker pull both images            failure: nothing running changes
  seed (migrations)                  failure: restore :previous, stop
  recreate containers, wait ready    here and at the public address
                                     failure: restore :previous and restart it
  append releases.log
  prune old images
```

A failed pull changes nothing that is running. A failed migration or readiness check puts the previous images back, but migrations that already committed stay in the database; the pre-deploy archive is the way back for those.

### Conventions

- **One install path.** `deploy.sh` both installs and updates. Setup only prepares the env file and folders, then calls it.
- **Idempotent.** Re-running `setup`, `deploy`, `restart`, `cron install`, and `prune` is safe.
- **Exit codes.** `0` ok, `1` a failure or an unhealthy stack, `2` usage. `status --check` and `backup` exit `1` on failure so cron and monitors can react.
- **Config lives in `~/visitspan/.env`**, never in the repository. Change it, then `visitspan restart`.
- **Every command names its environment,** and stops when the database name does not match it. `visitspan --env staging ...` also stops on any other host.
- **Destructive commands ask.** `restore` needs `--yes` and `--env`; `reset` needs a terminal, a `-dev`/`-test` database name, and the name typed back.
- **Alerts.** Failed backups and health transitions post to `ALERT_WEBHOOK_URL` when it is set (plain text for ntfy, Slack and Discord webhook shapes recognised).

## Operations cheat sheet

| When | Do this |
| --- | --- |
| Every day (automatic) | 02:30 `backup` (archive plus `BACKUP_REMOTE` copy). Every 5 min `status --check`. |
| Every week (automatic) | Sunday 03:45 `prune`. |
| Ship a change | `visitspan deploy COMMIT`, then `visitspan status`. |
| Release looks wrong | `visitspan rollback`. If the data is affected, `visitspan --env production restore --yes <pre-deploy archive>`. |
| Changed `.env` | `visitspan restart`. |
| Port clash or new port needed | `visitspan ports`, then `visitspan ports set cp=3100 --apply`. |
| Alert fired | `visitspan status`, then `visitspan logs <service> --tail 300`. |
| Someone is locked out | `vst pass reset email@example.com`. |
| Disk filling | `visitspan prune`, `docker system df`, check `data/video-storage` and `data/backups`. |
| New server | [Prepare](playbook/prepare-host.md), [install](playbook/first-install.md), copy back `.env`, restore the newest archive. |
| Once a quarter | Restore the newest archive into a `-dev` environment to prove the backups work. |

The full runbook for each task is in the [playbooks](#playbooks).

## Configuration

`~/visitspan/.env` is created by setup with random secrets, mode `600`. [`docker/.env.example`](docker/.env.example) documents every line. The ones operators change:

| Variable | Default | Meaning |
| --- | --- | --- |
| `VISITSPAN_ENV` | from setup | `development`, `staging` or `production`. Must match the database name. |
| `IMAGE_REGISTRY` | empty | Where CI pushes images, for example `ghcr.io/OWNER`. |
| `VISITSPAN_SIGNUP` | `open`, or `invite` on staging | `open` lets anyone create an account. `invite` allows only invited people. |
| `RATE_LIMIT_PER_WINDOW` | `60` | Requests one person can make in `RATE_LIMIT_WINDOW_MS` (a minute). |
| `RATE_LIMIT_ORG_PER_WINDOW` | `600` | The same, for everyone in one organization together. |
| `REPORTING_AI_MONTHLY_REQUESTS` | `1000` | Questions sent to the AI model each month, for the whole server. |
| `VIDEO_UPLOAD_MAX_MB` | `1024` | Largest browser upload. The app and Caddy both check it. |
| `BETTER_AUTH_URL` | from setup | The origin operators open. Becomes the Caddy host when `PROXY=caddy`. |
| `PROXY` | `none` | `caddy` serves HTTPS on 80/443. |
| `CP_BIND`, `CP_PORT` | `127.0.0.1`, `3000` | Control plane interface and port. See [Ports and interfaces](#ports-and-interfaces). |
| `EXEC_API_BIND`, `EXEC_API_PORT` | `127.0.0.1`, `8000` | Execution API interface and port. |
| `MONGO_BIND`, `MONGO_PORT` | `127.0.0.1`, `27017` | MongoDB interface and published port. Keep loopback. |
| `VISITSPAN_DATA_DIR` | `~/visitspan/data` | Everything stateful. Absolute, no spaces. |
| `COMPOSE_PROJECT_NAME` | folder name | Prefix for containers and image names. |
| `BACKUP_KEEP` | `14` | Archives kept locally. `0` keeps all. |
| `BACKUP_REMOTE` | empty | `rsync:user@host:/path` or `rclone:remote:path`. |
| `BACKUP_RECORDINGS` | `0` | `1` also copies recordings and artifacts. |
| `ALERT_WEBHOOK_URL` | empty | Receives health and backup alerts. |
| `DISK_ALERT_PERCENT` | `90` | Data disk use that counts as a problem. |
| `IMAGE_KEEP` | `5` | Release image tags kept for rollback. |
| `REPORTING_WHATSAPP_*` | empty | Complete set starts the reporting worker. |

Keep a private copy of `.env` with your backups. It holds secrets such as `CAMERA_CREDENTIAL_KEY` that a restored database depends on, and a regenerated file would have different values.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `Docker is installed, but the daemon is not reachable` | The SSH user is not in the `docker` group, or the daemon is stopped: `sudo systemctl status docker`. |
| `Missing .../.env. Run infra/scripts/initial-setup.sh first.` | Setup has not run on this folder, or the checkout is not at `<folder>/app` and `VISITSPAN_HOME` is unset. |
| Deploy stops at "Pre-deploy backup failed" | Nothing was changed. Read the error above it. Fix MongoDB or disk space, or run `visitspan deploy --skip-backup` knowingly. |
| Deploy ends "did not become ready" | The previous images were restored. `visitspan logs cp --tail 200` shows why the new one failed. |
| `status` says a service is `unhealthy` or `restarting` | `visitspan logs <service> --tail 200`. For MongoDB, see the next row. |
| MongoDB will not start, `permission denied` in its log | `ls -ln ~/visitspan/data/mongo` must show your UID. If it was created with `sudo`, `sudo chown -R "$USER": ~/visitspan/data`. |
| Uploads or jobs fail with permission errors | Same cause for `video-storage` and `video-artifacts`. Containers run as your UID, so those directories must be yours. |
| Caddy has no certificate | DNS for the host must point at this server and ports 80 and 443 must be reachable. `visitspan logs proxy`. |
| `port is already allocated`, or setup says a port is in use | Another environment or service has that port. `visitspan ports` shows ours; `visitspan ports set cp=... api=... db=... --apply` picks new ones. |
| `ports set` says the ports must differ | `CP_PORT`, `EXEC_API_PORT`, and `MONGO_PORT` are host ports on the same machine, so each needs its own number. |
| After changing the control plane port, the sign-in page redirects to the old one | `BETTER_AUTH_URL` still names the old port. `ports set` updates the usual form; a custom origin you set by hand has to be edited, then `visitspan restart`. |
| A job stays `running` after a worker died | Another worker takes it over within two minutes. After three failed starts it is marked failed and can be retried from the product. |
| `could not sign in to MongoDB` | `MONGODB_ROOT_PASSWORD` in `.env` is not the one this database was created with. |
| The app exits with "cannot start" and a list | Each line names a setting to fix in `.env`. Then `visitspan restart`. |
| Reporting worker not running | The `REPORTING_WHATSAPP_*` set is incomplete. Fill it in, then `visitspan restart`. |
| No alerts arrive | `ALERT_WEBHOOK_URL` is empty or unreachable. Test: `curl -d test "$ALERT_WEBHOOK_URL"`. The health check logs to `data/logs/cron.log` regardless. |
| Backups never leave the machine | `BACKUP_REMOTE` is empty. Set it and run `visitspan backup`. |
| Disk full | `visitspan prune`, `docker system df`, then look at `data/video-storage`, `data/backups`, and `data/logs`. |
| Cron jobs missing | `visitspan cron show`; `visitspan cron install` restores them. |

## Playbooks

Step-by-step SSH workflows. They assume the `visitspan` alias or PATH entry above.

| Workflow | Playbook | When to use it |
| --- | --- | --- |
| Prepare the host | [prepare-host.md](playbook/prepare-host.md) | The server does not yet have Docker, git, a firewall, or a checkout. |
| First install | [first-install.md](playbook/first-install.md) | The checkout exists and VisitSpan has never been installed on that host. |
| Set up staging | [staging.md](playbook/staging.md) | A second server that receives every merge to `main`. |
| Release | [release.md](playbook/release.md) | Ship a new revision, or go back to the previous one. |
| Operate | [operate.md](playbook/operate.md) | Health, logs, config changes, backups, restore, accounts, scheduled jobs. |
| Reset a non-production environment | [reset-non-production.md](playbook/reset-non-production.md) | A `-dev` or `-test` database should be discarded and the env file removed. |

Script flags and settings: [`scripts/SCRIPTS.md`](scripts/SCRIPTS.md).
