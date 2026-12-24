# Database migrations

A migration is a numbered change to the shared database: a new index, or a rewrite of stored data. `schemaMigrations` lists the ones a database has had. Both apps depend on them, but only the control plane runs them.

## Commands

For your own development database, from the repository root:

| Command | What it does |
| --- | --- |
| `pnpm initdb` | Sets up a new database: migrations, then roles, plan limits and the first superadmin. `pnpm seed` is the same command |
| `pnpm db:status` | Lists every migration, and which are waiting. Changes nothing |
| `pnpm db:migrate` | Runs the ones that are waiting |
| `pnpm db:seed` | Adds missing roles, permissions, plan limits and the first superadmin |

All of them can be run again safely. Each prints the environment and database first. Apart from `db:status`, they refuse staging, production, and a database on another machine whose name does not end in `-dev` or `-test`.

`pnpm dev` also runs waiting migrations when it starts, so a new one reaches your database as soon as the server reloads.

On a server, `visitspan deploy` takes a backup, runs the migrations, and only then starts the new version. There is no command to migrate production from a laptop. See [release](../infra/playbook/release.md).

## Add one

1. Add the next numbered file to `apps/control-plane/src/lib/db/migrations/`, for example `0009-audit-search.ts`. It exports one function that takes the database.
2. Add it to the end of the list in `index.ts` there.
3. Write a test for any change to stored data. `migrations.test.ts` already checks the numbering, a new database, an upgrade, and running each one twice.
4. Run `pnpm db:migrate`, then `pnpm db:status`.

## Rules

- **Never change a migration that has been released.** Databases that had it will not run it again. Add another one.
- **Write names out.** A migration uses collection and field names as plain text and calls no app code, so later changes to the app cannot change it.
- **Make it safe to run twice.** One that stops halfway runs again from its start.
- **Keep the previous version working.** The old containers serve requests while migrations run, and a rollback does not undo them. To rename or remove a field, add the new one in one release, and remove the old one in a later release.
- **Change the Python worker in the same release** when a stored field it uses changes.

## When something goes wrong

- **A migration fails.** The command names it and stops. Those before it stay. On a server, the running version stays up. Fix the cause and run it again.
- **"Another process is still running migrations."** Only one process migrates at a time, using a record in `migrationLock`. If that process died, the lock is free again after a minute.
- **"from a newer version" in `db:status`.** The database has had a migration this checkout does not know, usually after a rollback or on an older branch.
- **The change itself was wrong.** Add a migration that corrects it, or restore the backup that the deploy took.
