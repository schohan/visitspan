<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import { LOCATION_TYPES, locationTypes, wordsFor, type LocationType } from "@/lib/modules/premises/wording";
  import type { Location } from "./equipment.svelte";

  let { organizationId, location = null, onsaved, oncancel }: {
    organizationId: string;
    /** Leave it out to add one. */
    location?: Location | null;
    onsaved: (location: Location) => void;
    oncancel?: (() => void) | undefined;
  } = $props();

  const before = untrack(() => location);
  const uid = $props.id();
  let name = $state(before?.name ?? "");
  let type = $state<LocationType | "">(before?.type ?? "");
  let timezone = $state(before?.timezone ?? "UTC");
  let zones = $state([...new Set(["UTC", before?.timezone ?? "UTC"])]);
  let useHours = $state(Boolean(before?.configuration.operatingHours));
  let start = $state(before?.configuration.operatingHours?.start ?? "08:00");
  let end = $state(before?.configuration.operatingHours?.end ?? "18:00");
  let capacity = $state<number | null>(before?.configuration.capacity ?? null);
  let saving = $state(false);
  let error = $state("");
  const words = $derived(wordsFor(type || "other"));

  onMount(() => {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    zones = [...new Set([...zones, here, ...(Intl.supportedValuesOf?.("timeZone") ?? [])])];
    if (!before) timezone = here;
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    error = name.trim() ? "" : "Enter a location name.";
    if (error) return;
    saving = true;
    try {
      const body = { name: name.trim(), type, timezone, capacity: capacity ?? null, operatingHours: useHours ? { start, end } : null };
      const saved = await call<{ location: Location }>(`/api/orgs/${organizationId}/locations${before ? `/${before.id}` : ""}`, { method: before ? "PATCH" : "POST", body });
      onsaved(saved.location);
    } catch (reason) {
      error = messageOf(reason);
    } finally {
      saving = false;
    }
  }
</script>

<form class="grid gap-4" onsubmit={save} aria-busy={saving} aria-label={before ? `Change ${before.name}` : "Add a location"}>
  <label class="grid gap-2 text-sm font-semibold">Location name
    <input class="ui-field text-base" id={before ? `${uid}-name` : "setup-location-name"} placeholder="e.g. Grand Plaza Midtown, or Bus 7" bind:value={name} required maxlength="80" readonly={saving} />
  </label>
  <label class="grid gap-2 text-sm font-semibold">Type of place
    <select class="ui-field text-base" bind:value={type} required disabled={saving}>
      <option value="" disabled>Choose a type</option>
      {#each LOCATION_TYPES as item (item)}<option value={item}>{locationTypes[item]}</option>{/each}
    </select>
  </label>
  <label class="grid gap-2 text-sm font-semibold">Time zone
    <select class="ui-field text-base" bind:value={timezone} disabled={saving}>
      {#each zones as zone (zone)}<option value={zone}>{zone.replaceAll("_", " ").replaceAll("/", " / ")}</option>{/each}
    </select>
  </label>
  <div class="grid gap-1">
    <label class="flex min-h-8 items-center gap-2 text-sm font-semibold">
      <input type="checkbox" bind:checked={useHours} disabled={saving} /> Set {words.hours}
    </label>
    <p class="text-sm text-muted">Leave this off for a place that never closes. The average stay needs {words.hours}.</p>
  </div>
  {#if useHours}
    <div class="grid gap-3 sm:grid-cols-2">
      <label class="grid gap-2 text-sm font-semibold">{type === "bus" ? "Service starts" : "Opening time"}
        <input class="ui-field text-base" type="time" bind:value={start} required readonly={saving} />
      </label>
      <label class="grid gap-2 text-sm font-semibold">{type === "bus" ? "Service ends" : "Closing time"}
        <input class="ui-field text-base" type="time" bind:value={end} required readonly={saving} />
      </label>
    </div>
  {/if}
  <div class="grid gap-1">
    <label class="grid gap-2 text-sm font-semibold">Capacity (optional)
      <input class="ui-field text-base" type="number" min="1" max="1000000" step="1" aria-describedby={`${uid}-capacity`} bind:value={capacity} readonly={saving} />
    </label>
    <p id={`${uid}-capacity`} class="text-sm text-muted">How many people fit. The Dashboard then also shows how full it is.</p>
  </div>
  {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
  <div class="flex flex-wrap gap-2">
    <button class="ui-button ui-button--primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save location"}</button>
    {#if oncancel}<button class="ui-button" type="button" disabled={saving} onclick={oncancel}>Cancel</button>{/if}
  </div>
</form>
