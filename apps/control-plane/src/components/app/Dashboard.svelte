<script lang="ts">
  import { untrack } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import type { PreviewList, Problem } from "@/lib/features/video-processing/preview";
  import type { measureTraffic } from "@/lib/modules/premises/traffic";
  import Alert from "../ui/Alert.svelte";
  import DateRange from "../ui/DateRange.svelte";
  import EmptyState from "../ui/EmptyState.svelte";
  import NumberCard from "../ui/NumberCard.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import FootagePreview from "./FootagePreview.svelte";
  import SetupChecklist from "./SetupChecklist.svelte";
  import TrafficChart from "./TrafficChart.svelte";
  import type { Equipment } from "./equipment.svelte";

  let { organizationId, equipment, can, onupload, onsetup, onopen, onrecordings }: {
    organizationId: string;
    equipment: Equipment;
    can: (permission: string) => boolean;
    onupload: () => void;
    onsetup: () => void;
    onopen: (recordingId: string) => void;
    onrecordings: () => void;
  } = $props();

  type Traffic = Awaited<ReturnType<typeof measureTraffic>>;
  type Place = { id: string; name: string; timezone: string };

  // The address keeps what is chosen, so a reload or a shared link shows the same.
  const address = new URL(location.href).searchParams;
  let chosenLocation = $state(address.get("location") ?? "");
  let chosenCamera = $state(address.get("camera") ?? "");
  let period = $state(address.get("period") ?? "today");

  const seesFootage = $derived(can("camera.view"));
  const seesNumbers = $derived(can("analytics.view"));
  /** For people who see reports but not the list of locations. */
  let reported = $state<Place[] | null>(null);
  const places = $derived<Place[]>(can("location.view") ? equipment.activeLocations : reported ?? []);
  const place = $derived(places.find((item) => item.id === chosenLocation) ?? places[0]);
  const cameras = $derived(equipment.cameras.filter((item) => item.locationId === place?.id && item.status === "active"));
  const camera = $derived(cameras.find((item) => item.id === chosenCamera)?.id ?? "");
  const placesLoading = $derived(can("location.view") ? equipment.loading && !equipment.locations.length : reported === null);
  const firstRun = $derived(seesFootage && can("location.view") && !equipment.error && equipment.hasRecording === false);

  let traffic = $state.raw<Traffic | null>(null);
  let preview = $state.raw<PreviewList | null>(null);
  let shown = $state("");
  let error = $state("");
  let refresh = $state(0);
  let recordingId = $state("");
  let jump = $state.raw<{ from: number; until: number } | null>(null);
  let missed = $state("");

  let waiting = false;

  const scope = $derived(place ? new URLSearchParams({ locationId: place.id, period, ...(camera ? { cameraId: camera } : {}) }).toString() : "");
  const stale = $derived(shown !== scope);
  const counting = $derived(preview?.recordings.some((item) => item.count === "counting") ?? false);

  $effect(() => {
    if (can("location.view") || !seesNumbers) return;
    call<{ items: { _id: string; name: string; timezone: string }[] }>(`/api/orgs/${organizationId}/analytics/daily`)
      .then((body) => { reported = body.items.map((item) => ({ id: item._id, name: item.name, timezone: item.timezone })); },
        (reason) => { reported = []; error = messageOf(reason); });
  });

  $effect(() => {
    const query = scope;
    void refresh;
    if (!query || firstRun) return;
    const controller = new AbortController();
    waiting = true;
    const get = <T,>(path: string) => call<T>(`/api/orgs/${organizationId}/${path}?${query}`, { signal: controller.signal });
    Promise.all([seesNumbers ? get<Traffic>("analytics/traffic") : null, seesFootage ? get<PreviewList>("preview") : null]).then(([numbers, footage]) => {
      if (controller.signal.aborted) return;
      error = "";
      traffic = numbers;
      preview = footage;
      const recordings = footage?.recordings ?? [];
      untrack(() => {
        // Start with the newest recording that has something to see.
        if (shown !== query || !recordings.some((item) => item.id === recordingId)) {
          recordingId = (recordings.findLast((item) => item.entries || item.exits) ?? recordings.at(-1))?.id ?? "";
        }
        shown = query;
      });
    }, (reason) => { if (!controller.signal.aborted) error = messageOf(reason); })
      .finally(() => { if (!controller.signal.aborted) waiting = false; });
    return () => controller.abort();
  });

  $effect(() => {
    if (!counting && period !== "today") return;
    const timer = setInterval(() => { if (!waiting) refresh += 1; }, counting ? 4000 : 60_000);
    return () => clearInterval(timer);
  });

  function choose(next: { location?: string; camera?: string; period?: string }) {
    if (next.location !== undefined) { chosenLocation = next.location; chosenCamera = ""; }
    if (next.camera !== undefined) chosenCamera = next.camera;
    if (next.period !== undefined) period = next.period;
    jump = null;
    missed = "";
    const url = new URL(location.href);
    for (const [key, value] of [["location", chosenLocation], ["camera", chosenCamera], ["period", period === "today" ? "" : period]] as const) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    history.replaceState(history.state, "", url);
  }

  const dateAt = (moment: string | number) => new Date(moment).toLocaleDateString("en-CA", { timeZone: place?.timezone });
  const format = (moment: string, options: Intl.DateTimeFormatOptions) => new Date(moment).toLocaleString(undefined, { ...options, timeZone: place?.timezone });

  function openBucket(index: number) {
    if (!traffic) return;
    const start = traffic.series[index]!.start;
    if (traffic.unit === "day") {
      choose({ period: dateAt(start) });
      return;
    }
    const from = Date.parse(start);
    const until = Date.parse(traffic.series[index + 1]?.start ?? String(traffic.until));
    const candidates = preview?.recordings.filter((item) => Date.parse(item.start) < until && Date.parse(item.end) > from) ?? [];
    const found = candidates.find((item) => item.entries || item.exits) ?? candidates[0];
    missed = found || !seesFootage ? "" : `There is no footage to play from ${format(start, { hour: "numeric", minute: "2-digit" })}.`;
    if (!found) return;
    recordingId = found.id;
    jump = { from, until };
    document.getElementById("dashboard-preview")?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  const days = $derived(traffic ? Math.max(1, Math.round((Date.parse(String(traffic.until)) - Date.parse(String(traffic.from))) / 86_400_000)) : 1);
  const before = $derived(period === "today" ? "by this time yesterday" : days === 1 ? "the day before" : `in the ${days} days before`);

  function compare(now: number | null, then: number | null): string {
    if (now === null || !traffic) return traffic && counting ? "Counting now" : "No processed footage";
    if (then === null) return "";
    const full = traffic.coverage === "complete" && traffic.previous.coverage === "complete";
    const change = full && then > 0 ? Math.round(((now - then) / then) * 100) : null;
    const lead = change === null ? "" : change === 0 ? "Same as " : `${change > 0 ? "Up" : "Down"} ${Math.abs(change)}% from `;
    return lead ? `${lead}${then.toLocaleString()} ${before}` : `${then.toLocaleString()} ${before}`;
  }

  function length(seconds: number): string {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  }

  const reasons = {
    no_footage: "No processed footage", gaps: "Needs footage from every door for all opening hours", no_times: "Older counts have no times",
    always_open: "Needs a location that closes, with opening hours", not_finished: "Known after closing time", unbalanced: "Entries and exits differ too much",
    no_visits: "Nobody came", started_earlier: "This opening began the day before", one_door: "Choose all cameras to see this",
  } as const;

  const insideNote = $derived.by(() => {
    if (!traffic) return "";
    const { inside } = traffic;
    if (inside.count !== null) return `Estimate at ${format(inside.asOf, { ...(period === "today" ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" })}`;
    if (inside.reason === "not_finished") return "Not open yet";
    return inside.reason === "gaps" ? "Needs footage from every door since opening" : reasons[inside.reason];
  });
  const stayNote = $derived.by(() => {
    if (!traffic) return "";
    const { averageStay, previous } = traffic;
    if (averageStay.seconds === null) return reasons[averageStay.reason];
    return previous.averageStay.seconds === null ? `From ${averageStay.days} full ${averageStay.days === 1 ? "day" : "days"}` : `${length(previous.averageStay.seconds)} ${before}`;
  });
  const untimed = $derived(traffic ? traffic.series.reduce((sum, item) => sum + item.entries + item.exits, 0) < (traffic.entries ?? 0) + (traffic.exits ?? 0) : false);

  function problemText(problem: Problem): string {
    const recordings = (count: number) => (count === 1 ? "1 recording" : `${count} recordings`);
    if (problem.kind === "failed") return `${recordings(problem.count)} could not be counted.`;
    if (problem.kind === "unsupported") return `${recordings(problem.count)} could not be read. Export as MP4 with H.264 video.`;
    if (problem.kind === "gaps") return `${length(problem.seconds)} of footage is missing during opening hours.`;
    return "No recordings for these dates.";
  }
</script>

<PageHeader title="Dashboard">
  {#if seesFootage && can("camera.manage") && equipment.hasCamera && !firstRun}
    <button class="ui-button" type="button" onclick={onupload}>Upload recordings</button>
  {/if}
</PageHeader>

{#if equipment.error}<Alert>{equipment.error} <button class="ui-link" type="button" onclick={() => equipment.load()}>Try again</button></Alert>{/if}

{#if firstRun}
  <SetupChecklist {equipment} {can} {onsetup} {onupload} />
{:else if placesLoading}
  <Skeleton label="Loading the dashboard" rows={5} />
{:else if !place}
  <EmptyState title="No active location" text="Numbers and footage appear here once your organization has an active location." >
    {#if can("location.manage")}<button class="ui-button" type="button" onclick={onsetup}>Add a location</button>{/if}
  </EmptyState>
{:else}
  <div class="flex flex-wrap items-end gap-3" role="group" aria-label="What to show">
    <DateRange value={period} today={dateAt(Date.now())} onchange={(value) => choose({ period: value })} />
    {#if places.length > 1}
      <label class="grid min-w-0 gap-1 text-sm font-semibold">Location
        <select class="ui-field max-w-full" value={place.id} onchange={(event) => choose({ location: event.currentTarget.value })}>
          {#each places as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
        </select>
      </label>
    {/if}
    {#if cameras.length > 1}
      <label class="grid min-w-0 gap-1 text-sm font-semibold">Camera
        <select class="ui-field max-w-full" value={camera} onchange={(event) => choose({ camera: event.currentTarget.value })}>
          <option value="">All cameras</option>
          {#each cameras as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
        </select>
      </label>
    {/if}
    <p class="basis-full text-sm text-muted">{place.name} · times in {place.timezone.replaceAll("_", " ")}</p>
  </div>

  {#if error}<Alert>{error} <button class="ui-link" type="button" onclick={() => (refresh += 1)}>Try again</button></Alert>{/if}

  {#if !shown && !error}
    <Skeleton label="Loading numbers and footage" rows={6} />
  {:else if shown}
    <div class={["grid gap-6 transition-opacity sm:gap-8", stale && "opacity-50"]} aria-busy={stale}>
      <div class={["grid items-start gap-5", seesFootage && traffic && "lg:grid-cols-[minmax(0,1fr)_16rem]"]}>
        {#if traffic}
          <section class={["grid gap-3", seesFootage && "lg:col-start-2 lg:row-start-1"]} aria-labelledby="numbers-heading">
            <h2 id="numbers-heading" class="sr-only">Numbers</h2>
            <dl class={["grid grid-cols-2 gap-3", seesFootage ? "lg:grid-cols-1" : "lg:grid-cols-4"]}>
              <NumberCard label="Entered" value={traffic.entries?.toLocaleString() ?? null} note={compare(traffic.entries, traffic.previous.entries)} />
              <NumberCard label="Exited" value={traffic.exits?.toLocaleString() ?? null} note={compare(traffic.exits, traffic.previous.exits)} />
              <NumberCard label="People inside" value={traffic.inside.count?.toLocaleString() ?? null} prefix={traffic.inside.count !== null && traffic.inside.atLeast ? "at least" : ""} note={insideNote} />
              <NumberCard label="Estimated average stay" value={traffic.averageStay.seconds === null ? null : length(traffic.averageStay.seconds)} note={stayNote} />
            </dl>
            {#if traffic.coverage === "partial"}<p class="text-xs text-muted">Counts leave out times without processed footage.</p>{/if}
          </section>
        {/if}
        {#if preview}
          <div id="dashboard-preview" class="grid min-w-0 scroll-mt-20 gap-3 lg:col-start-1 lg:row-start-1">
            {#if missed}<Alert tone="info">{missed}</Alert>{/if}
            {#if preview.recordings.length}
              <FootagePreview {organizationId} recordings={preview.recordings} timezone={place.timezone} bind:recordingId {jump} ondetails={onopen} />
              {#if preview.truncated}<p class="text-sm text-muted">Showing the newest {preview.recordings.length.toLocaleString()} recordings. Choose fewer days to see the others.</p>{/if}
            {:else}
              {@const latest = preview.latest}
              <EmptyState title="No footage to play for these dates" text={traffic?.entries != null ? "The footage has expired. Its counts are kept." : "Nothing was recorded or uploaded for these dates."}>
                {#if latest}<button class="ui-button" type="button" onclick={() => choose({ period: dateAt(latest) })}>Show {format(latest, { dateStyle: "medium" })}</button>{/if}
              </EmptyState>
            {/if}
          </div>
        {/if}
      </div>

      {#if traffic}
        <section class="ui-panel grid gap-4 p-4 sm:p-6" aria-labelledby="traffic-heading">
          <div>
            <h2 id="traffic-heading" class="text-xl">Entries and exits by {traffic.unit}</h2>
            <p class="text-sm text-muted">{traffic.unit === "day" ? "Select a day to see its hours." : seesFootage ? "Select an hour to see its footage." : "Point to an hour to see its numbers."}</p>
          </div>
          <TrafficChart series={traffic.series} unit={traffic.unit} timezone={traffic.timezone} {untimed} onselect={openBucket} />
        </section>
      {/if}

      {#if preview}
        <section class="grid gap-3" aria-labelledby="attention-heading">
          <h2 id="attention-heading" class="text-xl">Needs attention</h2>
          <ul class="grid gap-2">
            {#each preview.problems as problem (problem.cameraId + problem.kind)}
              <li class="ui-panel flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 text-sm">
                <span><strong>{problem.camera}</strong> · {problemText(problem)}</span>
                {#if problem.kind === "failed" || problem.kind === "unsupported"}<button class="ui-button" type="button" onclick={onrecordings}>Open recordings</button>
                {:else if can("camera.manage")}<button class="ui-button" type="button" onclick={onupload}>Upload footage</button>{/if}
              </li>
            {:else}
              <li class="text-sm text-muted">Nothing needs your attention for these dates.</li>
            {/each}
          </ul>
        </section>
      {/if}
    </div>
  {/if}
{/if}
