# Platform brief

## Product

Name: Visitspan.

The control plane in `apps/control-plane/` is the Astro app. It registers recordings and reads visits. The execution plane in `apps/execution-plane/` is the Python app described in `docs/architecture/processing-plane.md`. It executes the video chain. The mock feature folder is still only a placeholder.

## Tenant

Noun: organization.

A user belongs to one organization. A soft-deleted membership no longer counts. A deactivated membership still counts until it is removed or restored.

The superadmin membership has a null `organizationId`. That membership is the only cross-tenant path, and only the `/api/admin/...` routes use it to operate across organizations. Superadmin may also call tenant routes for an active organization.

## First workflow

Video processing. Astro creates the `videoFiles` and `processingJobs` documents. The Python worker claims queued jobs and writes `frameIndex`, `tracks`, `crossings`, `personEvents`, and `visits`. The TypeScript modules under `apps/control-plane/src/lib/features/video-processing/` define that contract.

The mock feature folder is `example`:

- `docs/features/example/`
- `apps/control-plane/src/lib/features/example/workflows/placeholder/`

It has no collection, no permissions, and no API routes.

## Collections

Global, with no `organizationId` filter:

- `users`
- `permissions`
- `roles`
- `rolePermissions`
- `systemConfig`
- `schemaMigrations`

Tenant-scoped. Every query includes `organizationId`:

- `organizations` (the tenant id is both `_id` and `organizationId`)
- `teams`
- `memberships`
- `invites`
- `billingAccounts`
- `apiKeys`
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
