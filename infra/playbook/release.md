# Release

Replace the running stack with a newer checkout on the same server, or go back to the previous release. The host already has a successful [first install](first-install.md).

CI builds both images from every commit on `main`, after all checks pass, and pushes them to `IMAGE_REGISTRY` tagged with the full commit. The server runs exactly those images.

## Release a commit

```bash
visitspan deploy 3f9c2a1b7d04
```

The commit must be on `main`. The checkout on the server must have no local changes. Add `--env` to be sure of the host, for example `visitspan --env staging deploy 3f9c2a1b7d04`.

Release to staging first. Then give production the same commit.

## What the script does

1. Moves the server's checkout to that commit, so the scripts and `compose.yaml` match the images.
2. Starts MongoDB if needed and takes a **database backup** into `~/visitspan/data/backups`. Migrations are not reversible, so this archive is the way back. A failed backup stops the deploy before anything changes. `--skip-backup` skips it.
3. Tags the running `:current` images as `:previous`, and pulls the new ones as `:current` and `:<commit>`.
4. Runs [migrations](../../docs/migrations.md), printing each one as it finishes. The web app never runs them itself, and is not ready until they are done.
5. Recreates the application containers and waits for `/api/ready`, on this host and at `BETTER_AUTH_URL`.
6. Appends the release id to `~/visitspan/data/releases.log`.
7. Removes release images older than the newest `IMAGE_KEEP` (default 5), dangling layers, and week-old build cache.

If the pull or the migrations fail, the running containers stay as they are. If the new release does not become ready, the previous images and checkout come back and start again, and the command exits with an error. Migrations that already committed stay in the database. A stopping worker hands its job back to the queue, and a job whose worker died is picked up again within two minutes.

In development, `visitspan deploy --build` builds the checkout on the host instead.

## An env file from before exact releases

Add these to `~/visitspan/.env` before the next deploy: `VISITSPAN_ENV`, `IMAGE_REGISTRY`, `MONGODB_ROOT_PASSWORD` and `MONGODB_APP_PASSWORD` (`openssl rand -hex 24` for each), and the new form of `MONGODB_URI`. [`.env.example`](../docker/.env.example) shows them. The next deploy restarts MongoDB with sign-in turned on and creates both users. The data stays.

## Go back to a previous release

If a release turns out to be bad after it was declared healthy:

```bash
visitspan rollback              # swap back to the :previous release
visitspan rollback 3f9c2a1b7d04 # or any release still listed in releases.log
```

Rollback starts images that are already on the host, so it takes seconds and needs no build. Running it twice swaps back again. After a failed deploy the previous release is already running, so name the release you want instead. The release id is recorded in `releases.log` with a `rollback` note.

Rollback does **not** undo database migrations. If the older code cannot read data written by a newer migration, restore the archive that the deploy took first:

```bash
visitspan --env production restore --yes ~/visitspan/data/backups/visitspan-visitspan-TIMESTAMP.archive.gz
```

Restoring replaces data written since that archive, so check the timestamp first.

## Check the release

```bash
visitspan status
```

The last lines of `status` are the newest entries in `releases.log`. Each line is a UTC timestamp and the release id, with `rollback` when it was a rollback.

Day-to-day checks, logs, and backups: [Operate](operate.md).
