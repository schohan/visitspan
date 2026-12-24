# Platform brief

## Product

Name: Visitspan.

The control plane in `apps/control-plane/` is the Astro app. It registers recordings and reads visits. The execution plane in `apps/execution-plane/` is the Python app described in `docs/architecture/processing-plane.md`. It executes the video chain. The mock feature folder is still only a placeholder.

## Tenant

Noun: organization.

A user belongs to one organization. A soft-deleted membership no longer counts. A deactivated membership still counts until it is removed or restored.

The superadmin membership has a null `organizationId`. That membership is the only cross-tenant path, and only the `/api/admin/...` routes use it to operate across organizations. Superadmin may also call tenant routes for an active organization. An API key never passes the superadmin check, whoever created it.

Setting up a new database seeds one superadmin from `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`. The seed does nothing while an active superadmin exists.

## Platform pages

The navigation on the left has up to three sections. Everyone in an organization sees Workspace. People who can manage something see Organization: Setup, Connections, Members and Billing, by permission. Superadmins also see Platform. The views and their permissions are in `apps/control-plane/src/lib/navigation/views.ts`.

The services behind the platform pages are in `apps/control-plane/src/lib/modules/admin/`.

| Page | What it does |
| --- | --- |
| `/app/admin/tenants` | Find an organization, or create one with a plan and an administrator invitation |
| `/app/admin/tenants/[orgId]` | Rename, change plan, suspend, deactivate or activate. Change member roles, end access, invite and revoke invitations. Recent audit entries |
| `/app/admin/users` | Find an account. Suspend, reactivate, sign out everywhere, email a password reset |
| `/app/admin/pricing` | Currencies, prices and plan cards. Stored in `systemConfig` under `pricing` |
| `/app/admin/discounts` | Create discount codes, change their number of uses, turn them off |
| `/app/admin/plans` | Public site files and launch checks |

Suspending an account sets `users.suspendedAt`, ends its sessions and stops the API keys and folder connections it created. A superadmin cannot be suspended. Not built: adding or removing superadmins, and deleting an organization or account.

## First workflow

Video processing. Astro creates the `videoFiles` and `processingJobs` documents. The Python worker claims queued jobs and writes `frameIndex`, `tracks`, `crossings`, `personEvents`, and `visits`. The TypeScript modules under `apps/control-plane/src/lib/features/video-processing/` define that contract.

## Collections

Global, with no `organizationId` filter:

- `users`
- `permissions`
- `roles`
- `rolePermissions`
- `systemConfig`
- `schemaMigrations`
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

- SSO/SAML waits. `enableSsoSaml` is off globally and on the free, team, and platform tiers. The enterprise tier definition turns the flag on. No SSO code ships.
- A second queue waits. `processingJobs` is the queue. The Python worker claims it. No Redis or BullMQ until that claim is the measured bottleneck. The Node worker entry connects, finds no job, and exits.
- Payments ship as a stub. Creating an organization creates a billing account. `enableBillingCheckout` stays off. `POST /api/orgs/[orgId]/billing/checkout` returns 403 `BILLING_CHECKOUT_DISABLED`. No Stripe SDK.

Until an email provider exists, invite creation returns the accept path to the inviter. Development logs may include that link. Production logs must not include the token.
