# First Install

Install VisitSpan on a prepared server. The checkout is already at `~/visitspan/app`. See [Prepare the host](prepare-host.md) if Docker, the firewall, or the clone is missing.

`initial-setup.sh` writes `~/visitspan/.env` only when that file is absent. A later run keeps the existing file and database.

Say which environment this is with `--env`. It decides the database name, and every later command checks that the two still match:

| `--env` | Database | Images |
| --- | --- | --- |
| `production` | `visitspan` | pulled from the registry |
| `staging` | `visitspan-staging` | pulled from the registry |
| `development` | `visitspan-dev` | built on the host |

## Set the origin before the first run

Pass `BETTER_AUTH_URL` (and `CP_BIND` if you are not using the proxy) in the environment of the first run. The script copies them into `~/visitspan/.env`. To change them afterward, edit that file and run `visitspan restart`.

From an SSH session, with HTTPS through the Caddy proxy:

```bash
ssh user@your-server
cd ~/visitspan/app

BETTER_AUTH_URL=https://visitspan.example.com \
infra/scripts/initial-setup.sh \
  --env production \
  --admin-email you@example.com \
  --proxy caddy
```

The same command from your laptop:

```bash
ssh user@your-server 'cd ~/visitspan/app && \
  BETTER_AUTH_URL=https://visitspan.example.com \
  infra/scripts/initial-setup.sh --env production --admin-email you@example.com --proxy caddy'
```

The data directory defaults to `~/visitspan/data`, so no `--data-dir` is needed. The default ports are 3000 (control plane), 8000 (execution API), and 27017 (MongoDB). If any of them is taken on this host, add `--cp-port`, `--api-port`, or `--db-port`.

Without a proxy, publish the control plane yourself and put your own TLS in front:

```bash
CP_BIND=0.0.0.0 BETTER_AUTH_URL=https://visitspan.example.com \
infra/scripts/initial-setup.sh --env production --admin-email you@example.com
```

Use `--env development` when this host is disposable. [`reset-env.sh`](reset-non-production.md) refuses any other name.

```bash
infra/scripts/initial-setup.sh \
  --env development \
  --admin-email you@example.com
```

To run a second environment on the same host, clone into another folder named for it, for example `~/visitspan-dev/app`, and give it its own ports so it does not collide with the first. Only one environment can use the Caddy proxy, because it owns ports 80 and 443.

```bash
mkdir -p ~/visitspan-dev && git clone <your-repo-url> ~/visitspan-dev/app
cd ~/visitspan-dev/app
infra/scripts/initial-setup.sh --env development --admin-email you@example.com \
  --cp-port 3100 --api-port 8100 --db-port 27117
```

Setup refuses a port that something else already holds, so a clash shows up before anything is built. Ports can be changed later without touching files by hand: see [Change ports](operate.md#change-ports).

Pass `--no-cron` on disposable environments that should not schedule backups.

## What the script does

1. Writes `~/visitspan/.env` (mode `600`) with random values for `BETTER_AUTH_SECRET`, `BOOTSTRAP_ADMIN_PASSWORD`, `CAMERA_CREDENTIAL_KEY`, `PROCESSING_SERVICE_TOKEN`, and the two MongoDB passwords.
2. Creates the data directories under `~/visitspan/data` and the `~/visitspan/bin/visitspan` command.
3. In development, builds the images and starts everything. In staging and production it stops here, because the first release needs settings that only you have. See [Start the first release](#start-the-first-release).
4. Starts the reporting worker only when the WhatsApp settings in the env file are complete. A fresh env file leaves them empty, so the worker stays stopped.
5. Installs three cron jobs: a nightly backup, a health check every five minutes, and a weekly image prune. See [Operate](operate.md#scheduled-jobs).

The script prints the bootstrap admin email and password. The password is also stored in `~/visitspan/.env`. It is used only while the database has no superadmin. Copy it to a password manager during this run. The account can sign in at once, without a verification email. It manages tenants and users under Platform in the navigation.

## Start the first release

Staging and production only. Edit `~/visitspan/.env`:

- `IMAGE_REGISTRY`: where CI pushes the images, for example `ghcr.io/OWNER`.
- `VISITSPAN_EMAIL_FROM` and `RESEND_API_KEY`: accounts need a verified email address, so the app refuses to start without email. In staging, `VISITSPAN_EMAIL_API_URL` can name a Resend-compatible test server instead, and then the key is optional. The containers must be able to reach it, so do not use `localhost`.

Sign this host in to the registry with an access token that can only read packages. Docker asks for the token, so it stays out of your shell history:

```bash
docker login ghcr.io --username YOUR_GITHUB_NAME
```

Then release a commit from `main` whose CI run has finished:

```bash
visitspan deploy COMMIT
```

It starts MongoDB and creates its two users, runs migrations and the first administrator, starts the apps, and waits until `/api/ready` answers here and at `BETTER_AUTH_URL`.

## Finish the setup

Two settings turn the scheduled jobs from "running" into "useful". Edit `~/visitspan/.env`:

- `BACKUP_REMOTE`: where nightly archives are copied, off this machine. `rsync:user@backup-host:/srv/backups/visitspan` or `rclone:myremote:visitspan-backups`. Set `BACKUP_RECORDINGS=1` to copy recordings too. Check it with `visitspan backup`.
- `ALERT_WEBHOOK_URL`: where health problems and failed backups are posted. An [ntfy.sh](https://ntfy.sh) topic URL works as is. Slack and Discord webhook URLs are recognised.

Then apply the change:

```bash
visitspan restart
```

## Check the install

```bash
visitspan status
```

`status` prints Compose service state, the control plane health response, disk use, and recent releases, then `OK`. It exits `1` and lists the problems if anything is wrong. Open `BETTER_AUTH_URL` in a browser and sign in with the bootstrap admin.

The reporting worker stays stopped until `REPORTING_WHATSAPP_*` in `~/visitspan/.env` is filled in. After editing that file, run `visitspan restart`.

Next release of this same checkout: [Release](release.md).
