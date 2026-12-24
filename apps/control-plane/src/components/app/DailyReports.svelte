<script lang="ts">
  import { onMount } from "svelte";
  import type { ReportResult } from "@/lib/features/reporting-assistant/contracts";

  let { organizationId }: { organizationId: string } = $props();
  type Daily = ReportResult & { name: string; from: string; timezone: string; generatedAt: string };
  let reports = $state<Daily[]>([]);
  let error = $state(false);
  let loading = $state(true);

  async function load() {
    try {
      const response = await fetch(`/api/orgs/${organizationId}/analytics/daily`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      reports = (await response.json()).items;
      error = false;
    } catch {
      error = true;
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load();
    const timer = setInterval(load, 900000);
    return () => clearInterval(timer);
  });
</script>

<section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="daily-heading">
  <div>
    <h2 id="daily-heading" class="text-2xl">Yesterday’s traffic</h2>
    <p class="mt-1 text-sm text-muted">Estimated crossings for each property’s local day. Late recordings are included on the next hourly refresh.</p>
  </div>
  {#if error}
    <p role="alert">Couldn't load daily reports. <button class="ui-link" onclick={load}>Try again</button></p>
  {:else if loading}
    <p role="status">Loading daily reports…</p>
  {:else}
    {#each reports as report}
      <article class="grid gap-2 border-t border-line pt-4 sm:grid-cols-[1fr_auto]">
        <div>
          <h3 class="font-semibold">{report.name}</h3>
          <p class="text-sm text-muted">{new Date(report.from).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: report.timezone })} · {report.timezone}</p>
        </div>
        {#if report.coverage === "unavailable"}
          <p class="text-muted">No processed footage</p>
        {:else}
          <p class="text-lg font-semibold">{report.counts.entries} entries · {report.counts.exits} exits</p>
        {/if}
        <p class="text-sm text-muted sm:col-span-2">
          {report.coverage === "partial" ? "Partial coverage. Counts exclude gaps." : report.coverage === "complete" ? "Full coverage." : "Check recording and processing status."}
          Updated {new Date(report.generatedAt).toLocaleTimeString(undefined, { timeStyle: "short", timeZone: report.timezone })} local time.
        </p>
      </article>
    {:else}
      <p>Add an active property in Locations and cameras to start receiving reports.</p>
    {/each}
  {/if}
</section>
