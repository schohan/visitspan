# Visitspan

Counts people entering and leaving a property from recorded security-camera video, for hotels. Stage: proof of concept, preparing for the first users.
Real users or data: no. Ask before assuming this is still true.

## Commands

- Run: `./run` (web app and worker). First-time setup is in `README.md`.
- Check the web app: `pnpm typecheck && pnpm test && pnpm build`
- Check the main journeys in a browser: `pnpm build && pnpm test:browser`. `PLAYWRIGHT_CHANNEL=chrome` uses your installed Chrome.
- Check the worker, from `apps/execution-plane`: `uv run --extra dev ruff check . && uv run --extra dev ruff format --check . && uv run --extra dev pytest`
- Check the scripts: `shellcheck run infra/scripts/visitspan infra/scripts/*.sh`
- Release and roll back: `infra/playbook/release.md`

The worker's database tests need `mongod` on the path, or `TEST_MONGODB_URI`.

## Where things live

- `apps/control-plane/`: Astro app. Sessions, organizations, uploads, reports and screens.
  - `src/pages/`: thin routes. Read input, then call a function in `lib/`.
  - `src/lib/modules/<module>/`: organizations, members, invitations, billing and premises.
  - `src/lib/features/<feature>/`: video processing and the reporting assistant.
  - `src/lib/middleware/tenant.ts`: sign-in, tenant and permission checks.
- `apps/execution-plane/`: Python worker and its private API. It owns running video jobs.
- `infra/`: images, Compose stack, release scripts and playbooks.
- `docs/architecture/processing-plane.md`: how the two apps share MongoDB.

## Rules

- Private routes go through `withRequest` and `runTenant`, with the permission they need.
- Every query on tenant-owned data includes `organizationId`.
- People can grant only the permissions they already hold.
- The two apps share document shapes. Change both, and both test suites, together.
- Change indexes and stored data only through a numbered migration that is safe to run again.
- Long work runs in `processingJobs`, safe to run twice. A worker writes results only while it holds the job.
- Never commit or log a secret, an invitation link or a stream address.
- Outside services are mocked in tests. Tests never use a real database.

## Working

- Plan first for changes with several steps or a design choice.
- Make the smallest change that fixes the root cause. Report unrelated problems; don't fix them here.
- Start a fix with a test that fails.
- Done means run and checked. Say what you didn't check.
- Update the README, playbook or feature document in the same change.
- Ask first: production, deleting data, spending money, messaging people, credentials.
