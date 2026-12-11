# Reset a Non-Production Environment

Discard a disposable VisitSpan environment on the server: containers, the Compose network, MongoDB's files, generated files under `VISITSPAN_DATA_DIR`, the cron jobs, and `~/visitspan/.env`.

Use this only for a database whose name ends in `-dev` or `-test`. Pass that name as `--db` during [first install](first-install.md), for example `visitspan-dev`.

## Guardrails

`reset-env.sh` exits without changing anything when any of these are true:

- `MONGODB_DB`, or a database name inside `MONGODB_URI`, does not end in `-dev` or `-test`.
- The system environment, the env file path, or any value in the env file contains `prod` or `production`.
- stdin is not a terminal.

On a terminal it asks you to type the exact `MONGODB_DB` value.

## Run it over SSH

Allocate a TTY so the confirmation prompt works.

```bash
ssh -t user@your-server '~/visitspan/bin/visitspan reset'
```

Keep the downloaded detector weights:

```bash
ssh -t user@your-server '~/visitspan/bin/visitspan reset --keep-models'
```

Also remove every local release image of this environment:

```bash
ssh -t user@your-server '~/visitspan/bin/visitspan reset --remove-images'
```

The folder itself, the checkout, and the `visitspan` command stay. A later install is a fresh [first install](first-install.md). The previous env file is gone, so the next `initial-setup.sh` generates new secrets and a new bootstrap password.

To remove the environment completely, run the reset, then `rm -rf ~/visitspan-dev` (the whole folder, with no `sudo` needed because every file belongs to you).
