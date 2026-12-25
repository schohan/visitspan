<script lang="ts" module>
  export type Organization = {
    id: string;
    name: string;
    slug?: string;
    settings?: {
      biometricProcessing?: boolean;
      retention?: { videoDays: number | null };
    };
  };
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import Alert from "../ui/Alert.svelte";
  import PageHeader from "../ui/PageHeader.svelte";

  let { organization, can, onchanged, onrenamed }: {
    organization: Organization;
    can: (permission: string) => boolean;
    onchanged: () => Promise<void> | void;
    onrenamed: (name: string) => void;
  } = $props();

  const path = $derived(`/api/orgs/${organization.id}`);
  let name = $state(untrack(() => organization.name));
  let videoDays = $state<number | null>(untrack(() => organization.settings?.retention?.videoDays ?? null));
  let saving = $state<"name" | "settings" | null>(null);
  let nameError = $state("");
  let nameNotice = $state("");
  let settingsError = $state("");
  let settingsNotice = $state("");

  async function saveName(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    nameNotice = "";
    nameError = name.trim() ? "" : "Enter an organization name.";
    if (nameError) return;
    saving = "name";
    try {
      const saved = await call<{ organization: { name: string } }>(path, { method: "PATCH", body: { name: name.trim() } });
      name = saved.organization.name;
      onrenamed(name);
      nameNotice = "Organization name saved.";
    } catch (reason) {
      nameError = messageOf(reason);
    }
    saving = null;
  }

  async function saveSettings(settings: object, notice: string) {
    if (saving) return;
    settingsNotice = "";
    settingsError = "";
    saving = "settings";
    try {
      await call(path, { method: "PATCH", body: { settings } });
      await onchanged();
      settingsNotice = notice;
    } catch (reason) {
      settingsError = messageOf(reason);
    }
    saving = null;
  }
</script>

<PageHeader title="Organization" note={organization.name} />

<section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="org-details-heading">
  <div>
    <h2 class="text-2xl" id="org-details-heading">Organization details</h2>
    {#if organization.slug}<p class="mt-1 text-sm text-muted">Organization ID <span class="font-semibold break-all text-ink">{organization.slug}</span></p>{/if}
  </div>
  {#if can("org.manage")}
    <form class="grid gap-2" onsubmit={saveName} aria-busy={saving === "name"}>
      <label class="text-sm font-semibold" for="edit-org-name">Organization name</label>
      <div class="flex flex-wrap items-start gap-2">
        <input id="edit-org-name" class="ui-field w-full sm:max-w-sm" bind:value={name} maxlength="80" required readonly={saving === "name"}
          oninput={() => { nameNotice = ""; nameError = ""; }} />
        <button class="ui-button" type="submit" disabled={saving !== null || name.trim() === organization.name}>{saving === "name" ? "Saving…" : "Save name"}</button>
      </div>
      {#if nameError}<Alert>{nameError}</Alert>{/if}
      {#if nameNotice}<Alert tone="info">{nameNotice}</Alert>{/if}
    </form>
  {:else}
    <p>{organization.name}</p>
  {/if}
</section>

{#if can("org.manage")}
  <section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="retention-heading">
    <h2 class="text-2xl" id="retention-heading">Video retention</h2>
    <form class="grid gap-4" aria-busy={saving === "settings"} onsubmit={(event) => {
      event.preventDefault();
      void saveSettings({ retention: { videoDays: videoDays ?? null } }, "Organization settings saved.");
    }}>
      <div class="grid gap-1">
        <label class="text-sm font-semibold" for="video-days">Keep video for (days)</label>
        <input id="video-days" class="ui-field w-full sm:max-w-40" type="number" min="1" max="3650" step="1" placeholder="No limit" aria-describedby="video-days-note" bind:value={videoDays} />
        <p id="video-days-note" class="max-w-prose text-sm text-muted">Older footage is deleted every day and cannot be recovered. Its counts stay in your reports. Leave this empty to keep footage until you delete it.</p>
      </div>
      <button class="ui-button w-fit" type="submit" disabled={saving !== null}>{saving === "settings" ? "Saving…" : "Save settings"}</button>
    </form>
    {#if organization.settings?.biometricProcessing}
      <div class="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-sm">
        <p class="max-w-prose">Face processing was allowed for this organization. Counting people does not need it.</p>
        <button class="ui-button" type="button" disabled={saving !== null} onclick={() => saveSettings({ biometricProcessing: false }, "Face processing is off.")}>Turn off face processing</button>
      </div>
    {/if}
    {#if settingsError}<Alert>{settingsError}</Alert>{/if}
    {#if settingsNotice}<Alert tone="info">{settingsNotice}</Alert>{/if}
  </section>
{/if}
