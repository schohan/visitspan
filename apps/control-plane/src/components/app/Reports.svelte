<script lang="ts">
  import { call, messageOf } from "@/lib/client";
  import type { TrafficReport } from "@/lib/modules/premises/report";
  import { locationTypes, wordsFor } from "@/lib/modules/premises/wording";
  import { placeHref } from "@/lib/navigation/views";
  import Alert from "../ui/Alert.svelte";
  import DateRange from "../ui/DateRange.svelte";
  import EmptyState from "../ui/EmptyState.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import ReportingChat from "./ReportingChat.svelte";
  import TrafficChart from "./TrafficChart.svelte";
  import { before, change, length, whyUnknown } from "./traffic";

  let { organizationId }: { organizationId: string } = $props();

  type Item = TrafficReport["items"][number];

  let period = $state("last 7 days");
  let chosen = $state("");
  let report = $state.raw<TrafficReport | null>(null);
  /** Every location, from a report of all of them. */
  let places = $state.raw<{ id: string; name: string }[]>([]);
  let shown = $state("");
  let error = $state("");
  let refresh = $state(0);

  const query = $derived(new URLSearchParams({ period, ...(chosen ? { locationId: chosen } : {}) }).toString());
  const items = $derived(report?.items ?? []);
  const only = $derived(items.length === 1 ? items[0]! : null);
  /** The words of a bus only when every row is one. */
  const words = $derived(wordsFor(items.length && items.every((item) => item.type === "bus") ? "bus" : "other"));
  const known = $derived(items.filter((item) => item.entries !== null && item.exits !== null));
  const full = (item: Item) => item.coverage === "complete" && item.previous.coverage === "complete";

  $effect(() => {
    const asked = query;
    const all = !chosen;
    void refresh;
    const controller = new AbortController();
    call<TrafficReport>(`/api/orgs/${organizationId}/analytics/report?${asked}`, { signal: controller.signal }).then((body) => {
      error = "";
      report = body;
      if (all) places = body.items.map((item) => ({ id: item.locationId, name: item.name }));
      shown = asked;
    }, (reason) => { if (!controller.signal.aborted) error = messageOf(reason); });
    return () => controller.abort();
  });

  const sum = (rows: Item[], key: "entries" | "exits") => rows.reduce((total, item) => total + (item[key] ?? 0), 0);
  function total(key: "entries" | "exits"): string {
    const then = known.every((item) => item.previous[key] !== null) ? known.reduce((count, item) => count + item.previous[key]!, 0) : null;
    return change(sum(known, key), then, known.length === items.length && items.every(full));
  }
  const when = $derived(items[0] ? before(period, items[0].from, items[0].until).replace(/^(in|by) /, "") : "");
  const dates = (item: Item) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: item.timezone })
    .formatRange(new Date(item.from), new Date(Date.parse(String(item.until)) - 1));
  const dateAt = (moment: string | number, timezone?: string) => new Date(moment).toLocaleDateString("en-CA", { timeZone: timezone });
  const footage = { complete: "Complete", partial: "Some missing", unavailable: "None processed" } as const;

  /** The Dashboard has the footage of that day. */
  function openDay(item: Item, index: number) {
    location.assign(`${placeHref(organizationId, "dashboard")}&${new URLSearchParams({ location: item.locationId, period: dateAt(item.series[index]!.start, item.timezone) })}`);
  }
</script>

{#snippet amount(value: number | null, note: string)}
  <td class="px-4 py-3 align-top"><span class="font-semibold tabular-nums">{value?.toLocaleString() ?? "—"}</span>{#if note}<span class="block text-xs text-muted">{note}</span>{/if}</td>
{/snippet}

<PageHeader title="Reports">
  {#if known.length}<a class="ui-button" href={`/api/orgs/${organizationId}/analytics/report.csv?${query}`} download>Download CSV</a>{/if}
</PageHeader>

<div class="flex flex-wrap items-end gap-3" role="group" aria-label="What to report">
  <DateRange value={period} today={dateAt(Date.now(), items[0]?.timezone)} onchange={(value) => (period = value)} />
  {#if places.length > 1}
    <label class="grid min-w-0 gap-1 text-sm font-semibold">Location
      <select class="ui-field max-w-full" bind:value={chosen}>
        <option value="">All locations</option>
        {#each places as place (place.id)}<option value={place.id}>{place.name}</option>{/each}
      </select>
    </label>
  {/if}
</div>

{#if error}<Alert>{error} <button class="ui-link" type="button" onclick={() => (refresh += 1)}>Try again</button></Alert>{/if}

{#if !report && !error}
  <Skeleton label="Loading the report" rows={4} />
{:else if report && !items.length}
  <EmptyState title="No active location" text="Reports begin once your organization has an active location with counted recordings." />
{:else if report}
  <section class={["grid gap-5 transition-opacity", shown !== query && "opacity-50"]} aria-labelledby="traffic-report-heading" aria-busy={shown !== query}>
    <div>
      <h2 id="traffic-report-heading" class="text-xl">{words.traffic}</h2>
      <p class="text-sm text-muted">{dates(items[0]!)}{#if known.some((item) => item.previous.entries !== null)}. The small numbers are from {when}. A percentage appears only when no footage is missing from either{/if}.</p>
    </div>
    <div class="ui-panel overflow-x-auto">
      <table class="w-full min-w-xl text-left text-sm" aria-label="Traffic by location">
        <thead class="text-muted">
          <tr class="border-b border-line">{#each ["Location", words.entered, words.exited, words.stay, "Footage"] as heading (heading)}<th class="px-4 py-2 font-semibold">{heading}</th>{/each}</tr>
        </thead>
        <tbody>
          {#each items as item (item.locationId)}
            <tr class="border-b border-line last:border-0">
              <th class="px-4 py-3 align-top font-normal">
                <span class="block font-semibold break-words">{item.name}</span>
                <span class="text-xs text-muted">{item.type === "other" ? "" : `${locationTypes[item.type]} · `}{item.timezone.replaceAll("_", " ")}</span>
              </th>
              {@render amount(item.entries, item.entries === null ? "" : change(item.entries, item.previous.entries, full(item)))}
              {@render amount(item.exits, item.exits === null ? "" : change(item.exits, item.previous.exits, full(item)))}
              <td class="px-4 py-3 align-top">
                {#if item.averageStay.seconds === null}—<span class="block text-xs text-muted">{whyUnknown(item.averageStay.reason, wordsFor(item.type))}</span>
                {:else}<span class="font-semibold">{length(item.averageStay.seconds)}</span>{#if item.previous.averageStay.seconds !== null}<span class="block text-xs text-muted">{length(item.previous.averageStay.seconds)}</span>{/if}{/if}
              </td>
              <td class="px-4 py-3 align-top">{footage[item.coverage]}</td>
            </tr>
          {/each}
        </tbody>
        {#if items.length > 1 && known.length}
          <tfoot>
            <tr class="border-t border-line">
              <th class="px-4 py-3 align-top font-semibold">All locations</th>
              {@render amount(sum(known, "entries"), total("entries"))}
              {@render amount(sum(known, "exits"), total("exits"))}
              <td class="px-4 py-3 align-top text-xs text-muted" colspan="2">{known.length < items.length ? `Leaves out ${items.length - known.length} without processed footage.` : ""}</td>
            </tr>
          </tfoot>
        {/if}
      </table>
    </div>
    {#if report.truncated}<p class="text-sm text-muted">Showing the first {items.length} locations.</p>{/if}
    {#if only && only.entries !== null}
      {@const place = only}
      <div class="ui-panel grid gap-4 p-4 sm:p-6">
        <div>
          <h3 class="text-lg">By {place.unit}</h3>
          <p class="text-sm text-muted">Select {place.unit === "day" ? "a day" : "an hour"} to open that day in the Dashboard.</p>
        </div>
        <TrafficChart series={place.series} unit={place.unit} timezone={place.timezone} {words}
          untimed={sum([place], "entries") + sum([place], "exits") > place.series.reduce((count, step) => count + step.entries + step.exits, 0)}
          onselect={(index) => openDay(place, index)} />
      </div>
    {/if}
  </section>
{/if}

<ReportingChat {organizationId} />
