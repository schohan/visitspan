# Release

Replace the running stack with a newer checkout on the same server, or go back to the previous release. The host already has a successful [first install](first-install.md).

`deploy.sh` builds images on the server. Push the revision to the remote your server clones from, then deploy.

## Roll out with a pull

`--pull` refuses a dirty working tree, then runs `git pull --ff-only` before building.

```bash
visitspan deploy --pull
```

If the server's checkout is already on the commit you want, omit `--pull`:

```bash
visitspan deploy
```

## What the script does

1. Starts MongoDB if needed and takes a **database backup** into `~/visitspan/data/backups`. Migrations are not reversible, so this archive is the way back. A failed backup stops the deploy before anything changes. `--skip-backup` skips it.
2. Tags the running `:current` images as `:previous`, when those images exist.
3. Builds new `:current` images and tags them with the git short SHA (or a UTC timestamp when the checkout is not a git repository). A dirty tree gets a `-dirty` suffix.
4. Runs database bootstrap (migrations).
5. Recreates the application containers and waits for `/api/health`.
6. Appends the release id to `~/visitspan/data/releases.log`.
7. Removes release images older than the newest `IMAGE_KEEP` (default 5), dangling layers, and week-old build cache.

On a failed build, the running containers stay as they are and the script exits. On a failed bootstrap or health check, image tags are pointed back at `:previous` and those containers are started again. Migrations that already committed stay in the database. A processing job left in `running` when the worker stops stays there until it is retried from the product.

## Go back to a previous release

If a release turns out to be bad after it was declared healthy:

```bash
visitspan rollback              # swap back to the :previous release
visitspan rollback 3f9c2a1b7d04 # or any release still listed in releases.log
```

Rollback starts images that are already on the host, so it takes seconds and needs no build. Running it twice swaps back again. The release id is recorded in `releases.log` with a `rollback` note.

Rollback does **not** undo database migrations. If the older code cannot read data written by a newer migration, restore the archive that the deploy took first:

```bash
visitspan restore --yes ~/visitspan/data/backups/visitspan-visitspan-TIMESTAMP.archive.gz
```

Restoring replaces data written since that archive, so check the timestamp first.

## Check the release

```bash
visitspan status
```

The last lines of `status` are the newest entries in `releases.log`. Each line is a UTC timestamp and the release id, with `rollback` when it was a rollback.

Day-to-day checks, logs, and backups: [Operate](operate.md).
