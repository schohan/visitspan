# Platform brief

## Product

Name: Visitspan.

The control plane in `apps/control-plane/` is the Astro app. It registers recordings and reads visits. The execution plane in `apps/execution-plane/` is the Python app described in `docs/architecture/processing-plane.md`. It executes the video chain. The mock feature folder is still only a placeholder.

## Tenant

Noun: organization.

A user belongs to one organization. A soft-deleted membership no longer counts. A deactivated membership still counts until it is removed or restored.

The superadmin membership has a null `organizationId`. That membership is the only cross-tenant path, and only the `/api/admin/...` routes use it to operate across organizations. In the tenant routes a superadmin can only manage members and invitations, until they assume a role. An API key never passes the superadmin check, whoever created it.

Setting up a new database seeds one superadmin from `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`. The seed does nothing while an active superadmin exists, apart from logging a note when `BOOTSTRAP_ADMIN_EMAIL` is not one. Superadmins add and remove others on the Users page, or with `visitspan superadmin` on the server (`pnpm superadmin` in a checkout). The last one cannot be removed.

### Assuming a role

To open an organization's workspace, a superadmin assumes a role in it and gives a reason. They then have exactly that role's permissions there, whatever else they hold. It lasts one hour, belongs to one sign-in, and covers one organization at a time. A banner on every page shows it, with an exit button.

- `assumedRoles` holds the current ones, keyed by session. The rules are in `accessIn` in `src/lib/middleware/tenant.ts`.
- `role.assume` and `role.exit` are audit entries of that organization. The first has the reason and the end time, so one that runs out has no exit entry. Changes made meanwhile carry `actor.assumedRole`.
- Creating API keys and folder connections is refused, because they would outlive the visit. Those a superadmin made earlier keep working.
- In an organization a superadmin belongs to, their own role applies without assuming one.
- Organization administrators cannot see these entries yet.

## Platform pages

The navigation on the left has up to three sections. Everyone in an organization sees Workspace. People who can manage something see Organization: Setup, Connections, Members and Billing, by permission. Superadmins also see Platform. The views and their permissions are in `apps/control-plane/src/lib/navigation/views.ts`. On wide screens it shows only icons. Hover or keyboard focus opens the labels over the page, and Keep sidebar open pins them in that browser.

The services behind the platform pages are in `apps/control-plane/src/lib/modules/admin/`.

| Page | What it does |
| --- | --- |
| `/app/admin/tenants` | Find an organization, or create one with a plan and an administrator invitation |
| `/app/admin/tenants/[orgId]` | Rename, change plan, suspend, deactivate or activate. Turn a feature on or off. Change member roles, end access, invite and revoke invitations. Assume a role. Recent audit entries |
| `/app/admin/users` | Find an account. Suspend, reactivate, sign out everywhere, email a password reset, add or remove a superadmin |
| `/app/admin/users/[userId]` | One person: tenants and teams, sign-ins, and changes to or by them. The same actions |
| `/app/admin/audit` | Search the audit entries of every tenant and the platform by tenant, person, action and date |
| `/app/admin/logs` | Search what the web app and the workers logged by tenant, person, request or job, level, service and date |
| `/app/admin/jobs` | The video jobs of every tenant by tenant and status. Try a failed one again |
| `/app/admin/processing/:id` | What happened to one recording, by its ID or a job's. Count it again. The footage and names need an assumed role with `camera.view` |
| `/app/admin/health` | Database, workers, job queue, disk, daily clean-up, WhatsApp replies and email |
| `/app/admin/pricing` | Currencies, prices and plan cards. Stored in `systemConfig` under `pricing` |
| `/app/admin/discounts` | Create discount codes, change their number of uses, turn them off |
| `/app/admin/plans` | Public site files and launch checks |

Suspending an account sets `users.suspendedAt`, ends its sessions and stops the API keys and folder connections it created. A superadmin cannot be suspended.

The Members view and the tenant page share `src/components/members/People.svelte`. A pending invitation can be emailed again with the same link, or get a new link, which stops the old one. Both start its 7 days again.

The audit page shows before and after values only for what the platform manages, listed in `SHOWN_VALUES` in `src/lib/modules/admin/audit.ts`. For cameras, recordings, visits, people and anything new, it shows only the names of the fields, because workspace data needs an assumed role. Audit entries are never deleted automatically.

The logs page reads files, not the database. Each service keeps five files of 20 MB in `LOG_DIR` and replaces the oldest. Every line written during a request carries its ID, and its tenant and person once they are known. A video job's lines carry the ID of the request that queued it. `src/lib/log.ts` and the worker's `logs.py` remove addresses, passwords and keys before writing, with the same rules. Change them together.

Not built: deleting an organization or account.

## First workflow

Video processing. Astro creates the `videoFiles` and `processingJobs` documents. The Python worker claims queued jobs and writes `frameIndex`, `tracks`, `crossings`, `personEvents`, and `visits`. The TypeScript modules under `apps/control-plane/src/lib/features/video-processing/` define that contract.

## Traffic numbers

`src/lib/modules/premises/traffic.ts` is the only place that counts entries and exits. The Dashboard, the daily report, reporting chat and `GET /api/orgs/:orgId/analytics/traffic` all read it, so they agree. The route takes `locationId` and `period`, such as `today` or `from 2026-10-01 to 2026-10-07`, in the location's time zone.

`GET /api/orgs/:orgId/analytics/report` returns the same for every active location (100 at most), or for `locationId`. `report.csv` is the same as a file: a row for each hour of one or two days, or for each day of a longer period. An empty cell is unknown.

A location has a `type` and an optional `configuration.capacity`. `src/lib/modules/premises/wording.ts` turns the type into words, such as Boarded for a bus. The type never changes what is counted. Older locations have no type and read as `other`.

- `cameraId` counts one camera. People inside and average stay then need that camera to be the only door.
- `previous` holds the totals of the same length of time before.
- Unknown is `null` with a reason, never 0.
- Coverage compares processed footage with the location's opening hours, or the whole day if none are set.
- Counts outlive their footage. They go when the event limit removes them, or when a person deletes the recording.
- People inside is entries minus exits since opening, up to the last time every door has footage. It is marked `atLeast` when people were already inside.
- Average stay is the average exit time minus the average entry time. It needs opening hours, a finished day, footage from every door, and entries within 10% of exits. A place that never closes gets no figure. It is never one person's stay.

The older `analytics/occupancy`, `entries`, `exits` and `visit-duration` routes read only events and visits, which the default door count does not write. The app no longer uses them.

The pages for pipelines, the people registry and face settings are gone. Their data and API routes remain, and `biometricProcessing` can only be turned off in the app.

## Footage preview

`src/lib/features/video-processing/preview.ts` serves the Dashboard: `GET /api/orgs/:orgId/preview` lists the recordings of a period and what needs attention, `/preview/:videoId` gives entries, exits and outlines of people, and `/preview/:videoId/media` the footage. All need `camera.view`. They never return track numbers, confidence, models or processing stages. Those stay in the superadmin routes under `/api/admin/processing/:id`. With `?videoId=`, the list holds the recordings of that recording's day.

## Collections

Global, with no `organizationId` filter:

- `users`
- `permissions`
- `roles`
- `rolePermissions`
- `systemConfig`: plan limits, prices and feature switches. A switch for one tenant has scope `org`
- `workerHeartbeats`: when each worker last looked for work
- `maintenance`: when the daily clean-up last ran and is next due
- `schemaMigrations`, `migrationLock`: see [database migrations](migrations.md)
- `signIns`: when, from where and with which browser each account signed in. MongoDB deletes each after 90 days. People get their own in the account download
- `assumedRoles`: the role each superadmin is acting with, and where
- `discountCodes`: created by superadmins. `redemptions` is raised in the same update that checks `maxRedemptions`

Tenant-scoped. Every query includes `organizationId`:

- `organizations` (the tenant id is both `_id` and `organizationId`)
- `teams`
- `memberships`
- `invites`
- `billingAccounts`
- `discountRedemptions`: one for each code an organization has used, with the terms copied from the code
- `apiKeys`
- `aiUsage`: AI requests per month, for the whole server
- `auditLogs`

Better Auth keeps credentials in its own `user`, `session`, `account`, and `verification` collections. Application users live in `users`, linked by `authUserId`.

No Phase 4 collection is created until a workflow is named.

## Limits

Scaffold defaults, stored on the tier and copied onto the billing account:

| Tier | Seats | Teams |
| --- | --- | --- |
| free | 5 | 3 |
| team | 25 | 10 |
| platform | 100 | 25 |
| enterprise | 500 | 100 |

The organization starts with one seat and one default team named General.

## What waits

- SSO/SAML waits. `enableSsoSaml` is off globally and on the free, team, and platform tiers. The enterprise tier definition turns the flag on. No SSO code ships, so the tenant page offers no switch for it. Add a feature to `FEATURES` in `src/lib/modules/admin/features.ts` once code reads its flag.
- A second queue waits. `processingJobs` is the queue. The Python worker claims it. No Redis or BullMQ until that claim is the measured bottleneck. The Node worker entry connects, finds no job, and exits.
- Payments ship as a stub. Creating an organization creates a billing account. `enableBillingCheckout` stays off. `POST /api/orgs/[orgId]/billing/checkout` returns 403 `BILLING_CHECKOUT_DISABLED`. No Stripe SDK.

Creating an invitation emails its link and also returns it to the inviter once, because email can be off or fail. An organization can send 50 invitation emails a day, counted in memory. Logs and audit entries never include the link.
