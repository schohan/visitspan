# Visitspan

Counts and reviews hotel visits from recorded camera video, for the organizations that own the cameras. Stage: proof of concept.
Real users or data: no.

## Commands

- Run: `./run` (first-time setup is in `README.md`)
- Check: `./check` (types, tests, build, lint, scripts). `./check browser` runs the main journeys in a real browser. `./check all` adds the image builds and scans, as CI does
- Database: `pnpm db:status`, `pnpm db:migrate`, `pnpm initdb`. How to add a migration: `docs/migrations.md`
- Release and roll back: `infra/playbook/release.md`

## Where things live

- `apps/control-plane/`: the Astro and Svelte web app, in TypeScript
  - `src/lib/features/<feature>/`: product features
  - `src/lib/modules/<module>/`: organizations, invites, roles, premises, billing
  - `src/lib/db/migrations/`: database changes, one numbered file each
  - `src/lib/navigation/views.ts`: the workspace views, their order and the permissions they need
  - `src/lib/help/topics.ts`: the text behind the help icon. When a page changes, update its topic
  - `src/pages/api/`: thin routes. They call a service in `src/lib/`
  - `src/lib/middleware/tenant.ts`: sign-in, tenant and permission checks
  - `src/styles/theme.css`, `src/components/ui/`: design tokens and shared components
  - `src/test/`: tests against a temporary MongoDB. `e2e/`: the browser journeys
- `apps/execution-plane/`: the Python worker that processes video, and its private API
- `infra/`: images, Compose, host scripts and runbooks. Start at `infra/README.md`
- `docs/platform-brief.md`: tenants, collections, and what is not built yet
- `docs/architecture/processing-plane.md`: how the two apps share work

## Rules

- Every query on a tenant-owned collection filters `organizationId`.
- Private tenant routes go through `runTenant` with a permission, then validate input and call the service. Changes write an audit record.
- The two apps share one MongoDB database. When a stored field or job status changes, change the TypeScript and Python code together.
- Video work runs in a `processingJobs` job, never inside a request, and must be safe to run twice.
- People can grant only the permissions they already hold.
- A worker writes results only while it holds the job.
- Tests never use a real database or a paid service.
- Never commit or log a secret, an invitation link or a stream address. Add each new setting, with a placeholder, to the matching `.env.example`.
- Change stored data only through a migration that is safe to run again.
- Before UI work, reuse the tokens and components above. Add a missing piece once, to the shared folder.

## Working

- Work on a branch and open a pull request. `main` takes only changes that pass CI.
- Stage files by name and check `git status` first. Never add everything at once.
- Plan first when a change has several steps or a design choice.
- Make the smallest change that fixes the root cause. Report unrelated problems instead of fixing them in the same change.
- A bug fix comes with a test that failed before it. Never weaken a test to make it pass.
- Done means run and checked. Say what you did not check.
- Update the matching document or runbook in the same change.
- Ask a person first: anything in production, deleting data, spending money, messaging people, credentials or access.
