<script lang="ts" module>
  export type Organization = {
    id: string;
    name: string;
    slug?: string;
    settings?: {
      biometricProcessing?: boolean;
      retention?: { videoDays: number | null; faceImageDays: number | null; embeddingDays: number | null };
    };
  };
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import Alert from "../ui/Alert.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import PeopleRegistry from "./PeopleRegistry.svelte";
  import Pipelines from "./Pipelines.svelte";

  let { organization, can, onchanged, onrenamed }: {
    organization: Organization;
    can: (permission: string) => boolean;
    onchanged: () => Promise<void> | void;
    onrenamed: (name: string) => void;
  } = $props();

  const path = $derived(`/api/orgs/${organization.id}`);
  const field = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
  const days = (value: string) => (value.trim() === "" ? null : Number(value));

  let name = $state(untrack(() => organization.name));
  let biometric = $state(untrack(() => organization.settings?.biometricProcessing === true));
  let videoDays = $state(untrack(() => field(organization.settings?.retention?.videoDays)));
  let faceDays = $state(untrack(() => field(organization.settings?.retention?.faceImageDays)));
  let embeddingDays = $state(untrack(() => field(organization.settings?.retention?.embeddingDays)));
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

  async function saveSettings(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    settingsNotice = "";
    settingsError = "";
    saving = "settings";
    try {
      await call(path, { method: "PATCH", body: { settings: {
        biometricProcessing: biometric,
        retention: { videoDays: days(videoDays), faceImageDays: days(faceDays), embeddingDays: days(embeddingDays) },
      } } });
      await onchanged();
      settingsNotice = "Organization settings saved.";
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
    <h2 class="text-2xl" id="retention-heading">Retention and biometrics</h2>
    <form class="grid gap-4" onsubmit={saveSettings} aria-busy={saving === "settings"}>
      <div class="grid gap-3 sm:grid-cols-3">
        <label class="grid content-start gap-1 text-sm font-semibold">Keep video for (days)
          <input class="ui-field" inputmode="numeric" placeholder="No limit" bind:value={videoDays} />
        </label>
        <label class="grid content-start gap-1 text-sm font-semibold">Keep face images for (days)
          <input class="ui-field" inputmode="numeric" placeholder="No limit" bind:value={faceDays} />
        </label>
        <label class="grid content-start gap-1 text-sm font-semibold">Keep face data for (days)
          <input class="ui-field" inputmode="numeric" placeholder="No limit" bind:value={embeddingDays} />
        </label>
      </div>
      <label class="flex min-h-8 items-center gap-2 text-sm">
        <input type="checkbox" bind:checked={biometric} />
        Allow biometric processing for this organization
      </label>
      {#if settingsError}<Alert>{settingsError}</Alert>{/if}
      {#if settingsNotice}<Alert tone="info">{settingsNotice}</Alert>{/if}
      <button class="ui-button w-fit" type="submit" disabled={saving !== null}>{saving === "settings" ? "Saving…" : "Save settings"}</button>
    </form>
  </section>
{/if}

{#if can("person.view")}<PeopleRegistry organizationId={organization.id} canManage={can("person.manage")} />{/if}
{#if can("pipeline.view")}<Pipelines organizationId={organization.id} canManage={can("pipeline.manage")} />{/if}
