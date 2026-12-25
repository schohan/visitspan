<script lang="ts">
  import { untrack } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import type { Camera } from "./equipment.svelte";

  let { organizationId, camera, onsaved, oncancel }: {
    organizationId: string;
    camera: Camera;
    onsaved: (camera: Camera) => void;
    oncancel: () => void;
  } = $props();

  const before = untrack(() => camera);
  let name = $state(before.name);
  let saving = $state(false);
  let error = $state("");

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    error = name.trim() ? "" : "Enter a camera name.";
    if (error) return;
    saving = true;
    try {
      const saved = await call<{ camera: Camera }>(`/api/orgs/${organizationId}/cameras/${before.id}`, { method: "PATCH", body: { name: name.trim() } });
      onsaved(saved.camera);
    } catch (reason) {
      error = messageOf(reason);
    } finally {
      saving = false;
    }
  }
</script>

<form class="grid gap-4" onsubmit={save} aria-busy={saving} aria-label={`Rename ${before.name}`}>
  <label class="grid gap-2 text-sm font-semibold">New camera name
    <input class="ui-field text-base" id={`camera-name-${before.id}`} bind:value={name} required maxlength="80" readonly={saving} />
  </label>
  {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
  <div class="flex flex-wrap gap-2">
    <button class="ui-button ui-button--primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save name"}</button>
    <button class="ui-button" type="button" disabled={saving} onclick={oncancel}>Cancel</button>
  </div>
</form>
