<script lang="ts">
  import { untrack } from "svelte";

  let { value, today, onchange }: {
    /** As the reports read it: "today", "last 7 days", "2026-10-01" or "from 2026-10-01 to 2026-10-07". */
    value: string;
    /** The date at the location, as 2026-10-01. */
    today: string;
    onchange: (value: string) => void;
  } = $props();

  const presets = [["today", "Today"], ["yesterday", "Yesterday"], ["last 7 days", "Last 7 days"], ["last 30 days", "Last 30 days"]] as const;
  const isPreset = $derived(presets.some(([id]) => id === value));
  let choosing = $state(false);
  let first = $state(untrack(() => today));
  let last = $state(untrack(() => today));

  // Show the dates that are in use, also when a chart or an address chose them.
  $effect(() => {
    const dates = value.match(/\d{4}-\d{2}-\d{2}/g);
    if (!dates) return;
    first = dates[0];
    last = dates[1] ?? dates[0];
  });

  function choose(next: string) {
    choosing = next === "custom";
    if (!choosing) onchange(next);
  }

  function apply(event: SubmitEvent) {
    event.preventDefault();
    choosing = false;
    onchange(first === last ? first : `from ${first} to ${last}`);
  }
</script>

<div class="flex flex-wrap items-end gap-3">
  <label class="grid gap-1 text-sm font-semibold">Dates
    <select class="ui-field" value={choosing || !isPreset ? "custom" : value} onchange={(event) => choose(event.currentTarget.value)}>
      {#each presets as [id, label] (id)}<option value={id}>{label}</option>{/each}
      <option value="custom">Choose dates</option>
    </select>
  </label>
  {#if choosing || !isPreset}
    <form class="flex flex-wrap items-end gap-3" onsubmit={apply}>
      <label class="grid gap-1 text-sm font-semibold">First day<input class="ui-field" type="date" bind:value={first} max={last < today ? last : today} required /></label>
      <label class="grid gap-1 text-sm font-semibold">Last day<input class="ui-field" type="date" bind:value={last} min={first} max={today} required /></label>
      <button class="ui-button" type="submit">Show</button>
    </form>
  {/if}
</div>
