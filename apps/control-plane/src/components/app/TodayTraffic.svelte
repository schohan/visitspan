<script lang="ts">
  import NumberCard from "../ui/NumberCard.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import type { measureTraffic } from "@/lib/modules/premises/traffic";

  type Location = { id: string; name: string };
  type Traffic = Awaited<ReturnType<typeof measureTraffic>>;

  let { organizationId, locations }: { organizationId: string; locations: Location[] } = $props();
  let rows = $state<Array<{ location: Location; traffic: Traffic | null }>>([]);
  let loading = $state(true);
  let refresh = $state(0);

  $effect(() => {
    void refresh;
    const org = organizationId;
    const wanted = locations;
    const controller = new AbortController();
    void Promise.all(wanted.map(async (location) => {
      const query = new URLSearchParams({ locationId: location.id, period: "today" });
      const response = await fetch(`/api/orgs/${org}/analytics/traffic?${query}`, { signal: controller.signal }).catch(() => null);
      return { location, traffic: response?.ok ? await response.json() as Traffic : null };
    })).then((found) => {
      if (controller.signal.aborted) return;
      rows = found;
      loading = false;
    });
    return () => controller.abort();
  });

  const clock = (value: string, timeZone: string) => new Date(value).toLocaleTimeString(undefined, { timeStyle: "short", timeZone });

  function insideNote({ inside, timezone, coverage }: Traffic): string {
    if (inside.count !== null) return `Estimate at ${clock(inside.asOf, timezone)}`;
    if (coverage === "unavailable") return "No processed footage yet";
    if (inside.reason === "no_times") return "Count these recordings again to estimate this";
    if (inside.reason === "started_earlier") return "This opening time began yesterday";
    if (inside.reason === "not_finished") return "Not open yet";
    return "Needs footage from every door since opening";
  }
</script>

<section class="grid gap-3" aria-labelledby="today-heading">
  <h2 id="today-heading" class="text-2xl">Today so far</h2>
  {#if loading}
    <Skeleton label="Loading today’s traffic" rows={2} />
  {/if}
  {#each rows as { location, traffic } (location.id)}
    <article class="ui-panel grid gap-3 p-4 sm:p-5" aria-label={`${location.name} today`}>
      <h3 class="font-semibold">{location.name}</h3>
      {#if traffic}
        <dl class="grid grid-cols-3 gap-3">
          <NumberCard label="Entered" value={traffic.entries} />
          <NumberCard label="Exited" value={traffic.exits} />
          <NumberCard label="People inside" value={traffic.inside.count} prefix={traffic.inside.count !== null && traffic.inside.atLeast ? "at least" : ""} />
        </dl>
        <p class="text-sm text-muted">
          People inside: {insideNote(traffic)}.
          {#if traffic.coverage === "partial"}Counts leave out times without processed footage.{/if}
        </p>
      {:else}
        <p class="text-sm" role="alert">Couldn’t load today’s traffic. <button class="ui-link" type="button" onclick={() => (refresh += 1)}>Try again</button></p>
      {/if}
    </article>
  {/each}
</section>
