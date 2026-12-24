# Visitspan hotel release review

December 13, 2026

**Recommendation: do not sell paid plans yet.** Anyone can create an account, unless `VISITSPAN_SIGNUP=invite`. Use an isolated test hotel with synthetic recordings until the checks below pass. This review covers the repository and local tests. It does not certify a deployed service, payment account or hotel network.

## Pricing proposal for review

These are the existing estimates in `apps/control-plane/config/plans.json`. The public site shows them, marked as sample prices, until a superadmin saves others at `/app/admin/pricing`. EUR, GBP and INR prices are estimates too. Annual checkout uses the full yearly total in USD.

| Plan | Monthly | Annual | Savings per year | Seats | Teams |
| --- | ---: | ---: | ---: | ---: | ---: |
| Starter | $0 | $0 | — | 5 | 3 |
| Team | $99 | $948 | $240 | 25 | 10 |
| Platform | $349 | $3,468 | $720 | 100 | 25 |
| Enterprise | Quote | Quote | — | 500 | 100 |

Only seats and teams have verified subscription limits. Do not sell exclusive features, storage, processing hours, camera counts or retention periods until enforced. Before approving prices, measure storage, processing and support cost for one representative property over a week. Multiply by expected properties per plan and include repeat processing. Agree on usage caps, overages, tax treatment, refunds and how long to allow overdue invoices. Current sandbox behavior retains access while past due, falls back to Starter on cancellation and preserves existing data.

## Release gates

| Area | Evidence and remaining work | Acceptance test |
| --- | --- | --- |
| Account access | Verification and recovery depend on the configured email sender. | A new hotel receives verification, signs in, recovers access and invalidates old sessions in staging. |
| Legal and support | Bundled legal text is draft. The company, jurisdiction and contact details are placeholders. | Replace the values, review the actual retention and deletion behavior, approve the policies and test every contact link. |
| First recording | Setup supports manual clips and a watched folder. Direct NVR imports are unavailable. | A hotel manager sets up one property without assistance and checks counts against a known clip. |
| Unattended delivery | Node.js 22+ is required. The Windows launcher needs device testing and a restart procedure. Synced clips are capped at 64 MiB. | Test scheduled exports, restart, unsupported files, outages and recovery on a hotel computer. Confirm exports preserve source timestamps. |
| Coverage and accuracy | Daily reports distinguish incomplete footage. Counts are estimates. | Compare with manually counted traffic at varied lighting and crowd levels. Agree on an accuracy threshold before publishing claims. |
| Notifications | Desktop notifications depend on an open workspace. Email checks use the control plane timer. | Close the browser, skip an export and confirm one email. Resume uploads and verify a second incident can trigger a new email. |
| Isolation and retention | Tests exercise organization separation. No production media lifecycle was observed. | Verify separate hotel users cannot see each other's videos, reports or billing. Demonstrate deletion of originals, artifacts and derived records under the agreed policy. |
| Operations | Infrastructure scripts support database archives and health checks. | Confirm HTTPS, worker health, storage capacity and off-host backups. Restore a test database and verify media recovery separately. Load-test simultaneous uploads and processing. |
| Paid launch | Test-only Stripe integration. Public prices are samples and live keys remain disabled. | Complete a real sandbox purchase, failed renewal, portal change, cancellation and webhook replay. Review the live-mode implementation and reconcile both billing collections before publishing. |

## Run a Stripe sandbox rehearsal

1. Use a development server with an isolated database. Never point it at production data. Set the exact app origin in `BETTER_AUTH_URL`.
2. Create fixed USD recurring prices in Stripe test mode. Configure `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and the matching price IDs from the control plane's `.env.example`. Only configured offers appear. Leave public pricing marked as sample prices. Checkout uses the USD price on the Pricing page.
3. Configure the test customer portal. Forward subscription creation, update and deletion events to `/api/webhooks/stripe`. The signing secret must match the forwarding endpoint.
4. For the test organization only, set a `systemConfig` document with key `enableBillingCheckout`, scope `org`, scopeId equal to its hexadecimal organization ID, valueType `boolean` and value `true`. Leave the global flag off.
5. Sign in as the organization administrator. Open Billing. To rehearse a discount, enter a code from `/app/admin/discounts` first and check that Stripe shows it. Confirm the amount and interval, use Stripe test details, then refresh after the webhook arrives. Check that the plan and limits match. Retry a webhook and confirm no additional subscription is created.
6. Manage the subscription from the portal. Verify cancellation restores Starter limits. Turn the organization flag off after the rehearsal.

A pending checkout reserves the selected price for one hour. Retry that offer to reopen the session. Production builds reject Stripe configuration and checkout. A future live rollout needs separate live credentials, explicit approval and isolated provider records. The flag alone cannot activate live charging.

## Local verification

The control-plane suite passed 73 tests and the execution-plane suite passed 33. Astro type checking and the production build passed. Stripe requests were mocked and webhook signatures used Stripe’s test helper. Email was mocked. These results do not verify a hosted purchase, sender deliverability, desktop notifications, the Windows launcher or a physical recorder. The Python suite reported a Starlette test-client deprecation warning. The package manager also reported a Svelte plugin peer dependency mismatch with Vite 7.
