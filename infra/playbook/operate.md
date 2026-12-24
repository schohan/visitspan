# Operate

Day-to-day commands for a server that is already installed. Every command is `visitspan ...`; see [the infra README](../README.md#one-folder-one-command) for the laptop alias or PATH entry. `visitspan help` lists them all. See [Release](release.md) to ship a new revision.

## Health

```bash
visitspan status
```

This prints `docker compose ps`, the control plane `/api/ready` answer, data disk use, and the five newest lines of `releases.log`. It ends with `OK`, or lists the problems and exits `1`: a container missing, stopped, or unhealthy, a failed ready response, a data disk at `DISK_ALERT_PERCENT` (default 90%) or fuller, recordings waiting while no video job has started for an hour, or, in staging and production, no database backup in the last 26 hours. It also shows how many video jobs failed in the last day. Any uptime monitor that can run a command can use that exit status.

A superadmin can see the database, workers, job queue and disk at `/app/admin/health`, and start a failed video job again at `/app/admin/jobs`. That page always uses 90% for the disk, and cannot see containers or backups.

`visitspan status --check` prints nothing when healthy. It is what the five-minute cron job runs. See [Scheduled jobs](#scheduled-jobs).

## Logs

Pick a service by short name: `cp` (control plane), `api` (execution API), `worker` (execution worker), `reporting`, `db` (MongoDB), `proxy` (Caddy). With no name you get every service.

```bash
visitspan logs cp -f
visitspan logs worker --tail 500
visitspan logs
```

The last 200 lines print by default. `-f` follows and holds the SSH session open until you interrupt it. Container logs rotate at 20 MB, five files per service. Anything not covered here: `visitspan compose ...` is `docker compose` for this stack.

A superadmin can search the same lines at `/app/admin/logs`, by tenant, person, request, level and date. The page reads `~/visitspan/data/logs/app`, where the web app, the video worker and the reporting worker each keep about 100 MB. Anything else, such as a crash at startup, the processing API, MongoDB and Caddy, is only in `visitspan logs`.

Each line from the web app and the worker is JSON. Addresses, passwords and keys are replaced before a line is written. To follow one upload on the server, take the `x-request-id` header of the response, or the `requestId` in the web app's log, and look for it in both:

```bash
visitspan logs cp --tail all | grep REQUEST_ID
visitspan logs worker --tail all | grep REQUEST_ID
```

## Change configuration

All settings live in `~/visitspan/.env`. It is outside the git checkout, so a fresh clone or `git clean` never touches it. Edit it, then apply the change:

```bash
ssh user@your-server 'nano ~/visitspan/.env'
visitspan restart
```

`restart` recreates the application containers so they read the file again. It does not rebuild images and does not restart MongoDB. It also starts the reporting worker once the `REPORTING_WHATSAPP_*` values are complete, and the Caddy proxy when `PROXY=caddy`. Changing `BETTER_AUTH_URL` or `PROXY` on a running host is a `restart` too.

## Change ports

The control plane, execution API, and MongoDB ports are one block in `~/visitspan/.env`, and nothing else hard-codes them. See what is set:

```bash
visitspan ports
```

Change any of them, and apply the change in one step:

```bash
visitspan ports set cp=3100 api=8100 db=27117 --apply
visitspan ports set cp-bind=0.0.0.0 --apply      # also api-bind=, db-bind=
```

- The command checks each value, requires the three ports to differ, and refuses one that is already in use on the host (`--force` overrides that check). When there is no proxy, it also moves the port inside `BETTER_AUTH_URL`. It never rewrites a custom origin, and it warns if you publish MongoDB beyond loopback.
- Without `--apply` the file is saved and nothing running changes until `visitspan restart`.
- Editing the block in `~/visitspan/.env` by hand and running `visitspan restart` does the same thing.
- A MongoDB port change recreates the `mongo` container, so the database restarts briefly. The apps reach it as `mongo:27017` inside the network, so they are unaffected.
- Behind the Caddy proxy, operators still use 443, so a control plane port change is invisible to them. Without a proxy, tell people the new address and update any firewall rule that named the old port.
- Check the result with `visitspan status`, which also confirms the control plane answers on its new port.

## Change a database password

Edit `MONGODB_APP_PASSWORD` in `~/visitspan/.env` and the same value inside `MONGODB_URI`, then run `visitspan restart`. The administrator password, `MONGODB_ROOT_PASSWORD`, must first be changed in MongoDB itself.

## Stop and start

Stop the control plane, execution plane, reporting worker, and proxy. MongoDB keeps running, and its files under `~/visitspan/data/mongo` are kept either way.

```bash
visitspan stop
```

Stop MongoDB as well:

```bash
visitspan stop --all
```

Start everything again from the images already on the host:

```bash
visitspan start
```

## Accounts

Create a sign-in account, or set a new password. These run inside the control plane container, so the host needs no Node. Allocate a terminal (`ssh -t`) so the password prompt works:

```bash
vst pass add teammate@example.com --name "Team Mate"
vst pass reset you@example.com
```

A reset signs out that account's existing sessions. Both commands write an audit entry.

To let an existing account manage every tenant and user, or to stop it:

```bash
vst superadmin list
vst superadmin add teammate@example.com
vst superadmin remove teammate@example.com
```

A superadmin can also suspend an account, sign it out or email a reset link in the app, under Platform, Users.

## Back up the database

`backup.sh` is the one command to run, by hand or from cron:

```bash
visitspan backup
```

It writes a gzip `mongodump` archive to `~/visitspan/data/backups` while the applications keep running, then, when `BACKUP_REMOTE` is set in the env file, copies the archives off the machine. The archive is mode `600`. Older archives are pruned according to `BACKUP_KEEP` (default `14`; `0` keeps every archive). The pre-deploy backups count toward that number.

`BACKUP_REMOTE` is one of:

- `rsync:user@host:/srv/backups/visitspan`: needs `rsync` and key-based SSH to that host
- `rclone:remote:path`: needs `rclone` with that remote configured (S3, Backblaze B2, and others)

Copies are additive. Files are never deleted at the destination, so a wiped local disk cannot wipe the remote copy. Prune the destination yourself. A failed dump or copy posts to `ALERT_WEBHOOK_URL`.

Set `BACKUP_RECORDINGS=1` to copy `video-storage` and `video-artifacts` too. They can be large, so the first copy takes a while and later ones transfer only what changed.

`visitspan backup --local-only` skips the copy. To write the archive somewhere specific, run `infra/scripts/backup-db.sh /path/to/dir` from the checkout.

Because MongoDB's files live in `~/visitspan/data/mongo`, a copy of the whole `~/visitspan` folder is also a full backup, but only when the database is stopped (`visitspan stop --all`). A live copy of those files is not consistent. Use the archives.

## Restore the database

`restore-db.sh` checks the gzip archive, stops the application containers, runs `mongorestore --drop`, runs migrations, starts the applications, and waits until they are ready. MongoDB itself stays up. `--yes` and the name of the environment are required.

```bash
visitspan --env production restore --yes ~/visitspan/data/backups/visitspan-visitspan-TIMESTAMP.archive.gz
```

An archive from another environment is restored into this one's database. For example, a production archive in staging becomes `visitspan-staging`. The database it came from is read from the file name, or from `--from DATABASE`. The copy holds real people's accounts, so treat staging as private while it is there.

Collections in the archive replace the current ones. Collections that are not in the archive are left as they are.

To rebuild a lost host: [prepare it](prepare-host.md), clone into `~/visitspan/app`, copy back `~/visitspan/.env`, and release a commit as in [first install](first-install.md). Copy the newest archive to the server and restore it, then bring the recordings back with `visitspan --env production restore-files --yes`. Keep a copy of `~/visitspan/.env` with the archives, in a password manager or other private storage. It holds secrets such as `CAMERA_CREDENTIAL_KEY` that a restored database depends on, and a regenerated file would have different values.

## Scheduled jobs

Setup installs three entries in the SSH user's crontab, inside a marked block that no other entry shares:

| When | Command | Purpose |
| --- | --- | --- |
| 02:30 daily | `visitspan backup` | Database archive and the off-host copy |
| Every 5 minutes | `visitspan status --check` | Silent when healthy. Prints the problems otherwise, and posts to `ALERT_WEBHOOK_URL` once when it turns unhealthy and once when it recovers |
| 03:45 Sunday | `visitspan prune` | Old release images and build cache |

Output goes to `~/visitspan/data/logs/cron.log`, trimmed to 2000 lines by the nightly backup.

```bash
visitspan cron show
visitspan cron install   # safe to repeat
visitspan cron remove
```

## Disk

`visitspan prune` removes release images beyond the newest `IMAGE_KEEP` and old build cache; it runs after every deploy and weekly. Recordings under `~/visitspan/data/video-storage` and `video-artifacts` are never removed by any script. `status` warns at `DISK_ALERT_PERCENT` so you can act before the disk fills.
