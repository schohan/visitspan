# UI overhaul plan

Status: approved on 2026-12-24 with the default decisions. All six phases are built. The findings below describe the app before it.

Goal: a building or bus manager opens Visitspan and sees how many people came in, went out, are inside and how long they stay, next to the footage that proves it. Processing internals move to a superadmin page.

The review used the built app with a throwaway database: a new customer signed up, added a location and a camera, and uploaded five clips.

## What is wrong today

### The numbers cannot be trusted yet

A new layout would only make these more visible, so they come first.

| Finding | Evidence |
| --- | --- |
| "Today's activity" shows zeros after a normal upload | After five counted clips the tiles showed 0 entries, while "Yesterday's traffic" on the same page showed 3. The tiles read `personEvents` and `visits`. The default door count writes only `crossings` |
| "Today" has no date filter | `Premises.svelte` calls `analytics/occupancy` without `from` or `to`, so it covers all time |
| "Processed recordings" stays empty | Same clips: Recordings listed five as Ready, Activity said to process one |
| Length of stay is never produced by the default flow | `SPEC.md` defers it. `visit-duration` returned no samples. An entrance and exit are only paired when they share a track or a known person |
| Counts leave reports once footage expires | A test confirmed it: retention sets the file to `deleted` and keeps its crossings, but `runReport` reads only `ready` files. History would shrink over time |
| Coverage is nearly always "partial" | `runReport` compares recordings with the full 24 hours, not the location's opening hours |

### The pages are built for the developer

- Activity has no chart, trend, comparison, date range or location filter. It shows a raw timestamp (`2026-12-24T22:36:40.666Z`).
- The recording preview, the best part of the product, is third in the menu. It is surrounded by pipeline versions, track IDs, confidence, "IoU" and processing stages.
- Setup mixes daily needs with a people registry, pipelines, and biometric and embedding retention.
- An empty account sees rows of zeros and five empty sections instead of one next step.
- On a phone, the dashboard is a long stack of single-number cards.

### The public site

- All copy is about hotels. Warehouses, malls and buses are not mentioned.
- It lists visit duration and occupancy by hour as available. Neither works in the default flow.
- Prices are marked as placeholders and the legal pages are marked as drafts.
- The layout sets no icon, canonical address or social image.

## Practices this plan follows

- Show a few numbers with context: each has a comparison and its own small trend. [Zoho](https://www.zoho.com/analytics/insightshq/dashboard-design-best-practices.html)
- Overview first, detail on request. [Toptal](https://www.toptal.com/designers/ui/dashboard-design-best-practices)
- Only what this audience needs. Too many measures cause dashboard fatigue. [TechTarget](https://www.techtarget.com/searchbusinessanalytics/tip/Good-dashboard-design-8-tips-and-best-practices-for-BI-teams)
- "People inside" is entries minus exits, so small errors add up. Reset it daily when the site is empty. A site that never empties needs another starting value. [XY Sense](https://xysense.zendesk.com/hc/en-us/articles/14920447605391-Custom-Headcount-Reset), [Butlr](https://docs.butlr.io/historical-occupancy/reporting-api-overview/calibration-overview)
- An accurate door count does not make an accurate occupancy figure, so label estimates and show coverage. [Density](https://density.io/resources/the-truth-behind-99-accurate-occupancy-sensors)
- Bus operators read boardings and alightings by route, stop and time. [Winnipeg Transit](https://info.winnipegtransit.com/en/open-data/passenger-counts/)

## The new app

### Navigation

| Section | Pages |
| --- | --- |
| Everyone | Dashboard, Recordings, Reports |
| Settings, by permission | Locations and cameras, Folder sync, Members, Billing, Organization |
| Platform, superadmins | Existing pages, plus Video processing |

Each recording has its own page under Recordings. The Dashboard gets its own preview. Reporting chat moves into Reports. Old addresses such as `?view=review&video=…` keep working.

### Dashboard

From top to bottom:

1. **Scope:** location, camera, and date (Today, Yesterday, 7 days, 30 days, custom), all in the location's time zone and kept in the address.
2. **Preview, the largest element:** the recording with simple person outlines. Below it is a timeline of entries and exits. Selecting a mark jumps to that moment. Recordings for the chosen period play in order.
3. **Four numbers beside the preview:** Entered, Exited, People inside, Average stay. Each compares with the same period before.
4. **Traffic by hour or day:** entries and exits, with missing footage shaded. Selecting an hour opens its recording in the preview.
5. **Needs attention:** only problems the manager can fix, such as a failed recording, missing footage or a camera with no uploads.

Rules:

- The preview shows Entry or Exit and a time. It never shows track IDs, confidence, model names or pipeline versions.
- Footage is recorded, not live. "People inside" says as of when.
- Missing data shows a dash and the reason, never 0.
- People without `camera.view` see the numbers and charts without the footage.
- A new account sees one setup checklist until its first result.
- Phones show the numbers in a 2 by 2 grid, then the preview, then the chart.

### Length of stay

The default count is anonymous, so it cannot say how long one person stayed. It can estimate the average: total time people spent inside, divided by entries.

Show the estimate only when every door is covered for the period and entries and exits roughly balance (proposed: within 10%). Otherwise show a dash and why. It also needs opening hours: a place that never closes, such as most hotels, is never known to be empty, so it gets no figure. Label it "Estimated average stay". Individual stays, ranges and repeat visits need recognition across cameras, which has privacy and legal consequences and is outside this plan.

### Building and bus wording

Add a type to each location: hotel, warehouse, mall, office, bus or other. It changes wording only: a bus shows Boarded, Got off and On board. An optional capacity adds a "percent full" figure. Counts by stop or route need position or schedule data that Visitspan does not receive, so they are outside this plan.

### Video processing page, superadmins

`/app/admin/processing/[videoId]`, opened from Jobs or by ID. It answers "what went wrong with this one video?"

| Part | Content |
| --- | --- |
| Verdict | Where it stopped or finished, and the error in plain words |
| Stages | Each run and stage, with state, attempt, worker and time taken |
| Input | Codec, size, frame rate, length, where the start time came from |
| Settings | Detector, model version, sampling rate, tracker, entry line |
| Checks | Totals against saved passages, frames sampled against expected, tracks by decision, including the ones not counted |
| Logs | Lines for this job and the request that queued it |
| Footage | The present player with boxes, tracks, confidence and frame stepping |
| Actions | Retry, run again, compare two runs |

Tenant footage stays behind an assumed role, as now. Without a role, a superadmin sees everything except the footage, recording name and camera name. With one, footage opens and the audit log records the role.

The diagnostic API is restricted the same way. Today it returns model and job details to anyone with `camera.view`.

### Settings

Pipelines, the people registry and face settings leave the customer pages. Nothing is deleted from the database. Video retention stays, as one labeled field in days with an explanation.

### Public site

Rewrite for building and fleet managers, with a section each for hotels, warehouses, malls and buses. Lead with the real dashboard. Claim only what the default flow does. Add the icon, canonical address, social image and sitemap. Restyle sign-in, sign-up and recovery to match.

### Look

Keep the present colors, fonts and tokens. Smaller page titles in the app. Add shared pieces once in `components/ui/`: page header, number card, chart, empty state, alert, status label, date range, skeleton. Draw charts as SVG with no new dependency. Meet WCAG 2.2 AA: keyboard use, contrast, a table behind each chart, and no meaning by color alone.

## Order of work

Each phase is one branch and one pull request, and leaves the app working.

| Phase | Work | Done when |
| --- | --- | --- |
| 1. Correct numbers | One service for totals, hourly and daily series, people inside, average stay and coverage, built on `runReport`. Include expired footage. Use opening hours. Retire the wrong tiles | The same clips give the same numbers in the dashboard API, daily report and chat. Tests fail before and pass after for each finding |
| 2. Foundation | Shared components, new navigation, old addresses. Split `Premises.svelte` (647 lines) into pages | Existing browser journeys pass on the new navigation |
| 3. Dashboard | Preview, numbers, chart, attention list, first-run checklist, customer preview API | A browser journey goes from sign-up to a number, and from a chart hour to its footage. Checked on a phone and by keyboard |
| 4. Video processing | Superadmin page, stage times written by the worker, restricted diagnostic API | A deliberately failed video can be explained from this page alone. A customer gets 403 |
| 5. Settings and reports | Location type and capacity, simpler settings, Reports with comparison and CSV export | A bus and a hotel show the right words |
| 6. Public site | Copy, pages, metadata, account pages | Every claim matches a passing test or is marked as planned |

Phase 4 can run beside phase 3 once phase 2 lands. Phase 4 changes the TypeScript and Python job documents together. New indexes or fields go through a migration. Each phase updates `lib/help/topics.ts` and the matching documents.

## Decisions

The plan assumes the first answer for each.

1. **Length of stay:** a labeled average, or wait for recognition of individuals?
2. **Superadmin footage:** keep the assumed role, or open footage directly from the debug page? Direct access is quicker but removes a promise the platform makes to tenants.
3. **Buses:** the whole vehicle only, or plan for stops and routes?
4. **People registry and face settings:** hide them from customers, or keep them under advanced settings?

Before launch a person must also supply final prices and reviewed legal text.

## Corrections

- The review reported clipped text in the collapsed sidebar. That was wrong: the text appears only in full-page test screenshots. The labels are hidden for people using the app.
- People inside has no comparison with the period before. It is a moment, not a total, and the two moments differ. It says as of when.
- The identity review list left the Dashboard. "Review visits" in Recordings still opens it.
- Yesterday's traffic for every property is now Reports with the date Yesterday.
- The public site gives each kind of place a part of the home page, not a page of its own.
- The home page shows a drawing of the Dashboard with sample numbers, marked as such. No real footage was available.
- Plans differ only in seats and teams, because nothing else is enforced. Email and priority support, longer retention and pipeline versions left the plan cards.
- An organization that had allowed face processing still sees a button to turn it off.

## Not checked

- Real footage. The review used generated clips and a stand-in detector, so count accuracy was not measured.
- The public pages on a phone, and the superadmin pages in a browser.
- Screen readers, contrast measurements and page speed.
