<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import OrganizationForm from "./OrganizationForm.svelte";
  import Members from "./Members.svelte";
  import Billing from "./Billing.svelte";
  import Premises from "./Premises.svelte";
  import AssumeRole from "./AssumeRole.svelte";
  import { shell } from "@/lib/navigation/shell.svelte";
  import { landingView, readPlace, views, viewsFor, type View } from "@/lib/navigation/views";

  type Organization = {
    id: string;
    name: string;
    slug?: string;
    plan?: string;
    status?: string;
    settings?: {
      biometricProcessing?: boolean;
      retention?: { videoDays: number | null; faceImageDays: number | null; embeddingDays: number | null };
    };
  };
  type Access = { organization: Organization; permissions: string[] };

  let { initial }: { initial: ReturnType<typeof readPlace> } = $props();

  let selectedOrg = $state(untrack(() => initial.org));
  let recordingId = $state(untrack(() => initial.video));
  let view = $state<View>(untrack(() => initial.view ?? "activity"));
  // Which view to land on depends on permissions, so wait for them.
  let needsLanding = untrack(() => initial.view === null);
  let shownPlace = "";
  let organizations = $state<Organization[]>([]);
  let organization = $derived(organizations.find((org) => org.id === selectedOrg));
  let loadingProfile = $state(true);
  let loadingWorkspace = $state(true);
  let profileError = $state("");
  let workspaceError = $state("");
  /** A superadmin opened an organization they have no role in. */
  let roleRequired = $state(false);
  let permissions = $state<string[]>([]);
  let profileUserId = "";
  let superadmin = $state(false);
  let hasHomeOrganization = $state(false);
  let setupFocused = $state(false);
  let editedName = $state("");
  let nameError = $state("");
  let nameNotice = $state("");
  let savingName = $state(false);

  const can = (key: string) => permissions.includes(key);

  async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(path, { signal });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Could not load the workspace.");
    return body as T;
  }

  async function loadProfile(signal?: AbortSignal) {
    loadingProfile = true;
    profileError = "";
    try {
      const profile = await read<{ user: { id: string }; organization: Organization | null; superadmin: boolean; actingIn: string | null }>("/api/me", signal);
      if (signal?.aborted) return;
      profileUserId = profile.user.id;
      superadmin = profile.superadmin;
      hasHomeOrganization = Boolean(profile.organization);
      organizations = profile.organization ? [profile.organization] : [];
      if (!selectedOrg) selectedOrg = profile.actingIn ?? profile.organization?.id ?? "";
    } catch (reason) {
      if (!signal?.aborted) profileError = reason instanceof Error ? reason.message : "Could not load your account.";
    } finally {
      if (!signal?.aborted) loadingProfile = false;
    }
  }

  async function loadAccess(id: string, signal?: AbortSignal) {
    const path = `/api/orgs/${encodeURIComponent(id)}`;
    const response = await fetch(path, { signal });
    const body = await response.json();
    let access: Access;
    if (response.ok) {
      access = body;
    } else if (body.code === "ROLE_REQUIRED") {
      if (!signal?.aborted && selectedOrg === id) roleRequired = true;
      return;
    } else if (response.status === 403 && body.code === "INSUFFICIENT_PERMISSION") {
      // Team roles can open diagnostic links without org.view permission.
      const [{ organization }, reporting] = await Promise.all([
        read<{ organization: Organization }>(path + "/processing?limit=1", signal),
        fetch(path + "/reporting/whatsapp", { signal }),
      ]);
      access = { organization, permissions: reporting.ok ? ["analytics.view"] : [] };
    } else {
      throw new Error(body.error ?? "Could not load the organization.");
    }
    if (signal?.aborted || selectedOrg !== id) return;
    organizations = [...organizations.filter((item) => item.id !== id), access.organization]
      .sort((left, right) => left.name.localeCompare(right.name));
    permissions = access.permissions;
    if (needsLanding || !viewsFor(permissions).some((item) => item.id === view)) view = landingView(permissions);
    needsLanding = false;
  }

  onMount(() => {
    const controller = new AbortController();
    void loadProfile(controller.signal);
    return () => controller.abort();
  });

  $effect(() => {
    const id = selectedOrg;
    if (loadingProfile || !id) return;
    const controller = new AbortController();
    loadingWorkspace = true;
    workspaceError = "";
    permissions = [];
    roleRequired = false;
    void loadAccess(id, controller.signal).catch((reason: Error) => {
      if (!controller.signal.aborted) workspaceError = reason.message;
    }).finally(() => {
      if (!controller.signal.aborted) loadingWorkspace = false;
    });
    return () => controller.abort();
  });

  $effect(() => {
    const id = selectedOrg;
    const video = recordingId;
    const currentView = view;
    if (loadingProfile || loadingWorkspace || workspaceError || roleRequired || !id) return;
    document.title = `${views.find((item) => item.id === currentView)?.label} · Visitspan`;
    const url = new URL(location.href);
    url.hash = "";
    url.searchParams.set("org", id);
    if (video) url.searchParams.set("video", video);
    else url.searchParams.delete("video");
    url.searchParams.set("view", currentView);
    // Back returns to the last view. Choosing another recording is not a new page.
    const place = `${id}/${currentView}`;
    const moved = shownPlace !== "" && shownPlace !== place;
    shownPlace = place;
    if (url.href === location.href) return;
    if (moved) {
      history.pushState(null, "", url);
      window.scrollTo(0, 0);
    } else {
      history.replaceState(history.state, "", url);
    }
  });

  function restorePlace() {
    const place = readPlace(new URL(location.href).searchParams);
    const next = place.view ?? landingView(permissions);
    if (place.org === selectedOrg && next === view && place.video === recordingId) return;
    if (place.org) selectOrganization(place.org);
    recordingId = place.video;
    view = next;
  }

  function openView(id: View) {
    // Also while permissions still load. Otherwise the landing view would replace this choice.
    needsLanding = false;
    view = id;
  }

  // Keep the navigation beside this page on the same organization and view.
  $effect(() => {
    if (loadingProfile || loadingWorkspace) return;
    if (roleRequired || (superadmin && !selectedOrg)) {
      shell.place = { org: "", orgName: "", permissions: [], view };
      return;
    }
    shell.place = { org: selectedOrg, orgName: organization?.name ?? "", permissions: workspaceError ? [] : permissions, view };
  });
  $effect(() => {
    shell.open = openView;
    return () => { shell.open = null; shell.place = null; };
  });

  function selectOrganization(id: string) {
    if (id === selectedOrg) return;
    loadingWorkspace = true;
    selectedOrg = id;
    recordingId = "";
    nameError = "";
    nameNotice = "";
    savingName = false;
  }

  $effect(() => {
    editedName = organization?.name ?? "";
  });

  function openCreatedOrganization(result: {
    organization: Organization;
    membership: { userId: string } | null;
  }) {
    selectOrganization(result.organization.id);
    organizations = [...organizations, result.organization].sort((a, b) => a.name.localeCompare(b.name));
    if (result.membership?.userId === profileUserId) hasHomeOrganization = true;
    needsLanding = false;
    view = "setup";
    setupFocused = true;
  }

  $effect(() => {
    if (setupFocused && !loadingWorkspace && !loadingProfile && view === "setup") {
      setupFocused = false;
      void tick().then(() => document.getElementById("workspace-setup-heading")?.focus());
    }
  });

  async function saveOrganizationName(event: SubmitEvent) {
    event.preventDefault();
    if (!organization || savingName) return;
    nameNotice = "";
    nameError = "";
    const name = editedName.trim();
    if (!name) {
      nameError = "Enter an organization name.";
      return;
    }
    const id = organization.id;
    savingName = true;
    try {
      const response = await fetch(`/api/orgs/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not save the organization name.");
      organizations = organizations.map((item) => item.id === id ? { ...item, name: body.organization.name } : item)
        .sort((a, b) => a.name.localeCompare(b.name));
      if (selectedOrg === id) {
        editedName = body.organization.name;
        nameNotice = "Organization name saved.";
      }
    } catch (reason) {
      if (selectedOrg === id) nameError = reason instanceof Error ? reason.message : "Could not save the organization name.";
    } finally {
      if (selectedOrg === id) savingName = false;
    }
  }
</script>

<svelte:window onpopstate={restorePlace} />

<div class="pt-4" data-help={!loadingProfile && roleRequired ? "assume-role" : !loadingProfile && !selectedOrg ? (superadmin ? "assume-role" : "new-organization") : view}>

{#if profileError}
  <p class="text-sm text-accent" role="alert">{profileError}</p>
  <button class="mt-2 ui-link text-sm" type="button" onclick={() => loadProfile()}>Try again</button>
{:else if loadingProfile}
  <p class="text-sm text-stone-600" role="status">Loading workspace…</p>
{:else if !selectedOrg && superadmin}
  <div class="grid justify-items-start gap-3 py-6">
    <h1 class="ui-page-title">Choose a tenant</h1>
    <p class="text-muted">You have no organization of your own. Choose a tenant, then assume a role to open its workspace.</p>
    <a class="ui-button ui-button--primary" href="/app/admin/tenants">Open tenants</a>
  </div>
{:else if !selectedOrg}
  <OrganizationForm superadmin={false} requiresAnotherAdmin={hasHomeOrganization} oncreated={openCreatedOrganization} />
{:else}
  <div class="flex flex-col gap-6 sm:gap-8">
    {#if organizations.length > 1}
      <div class="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 border-b border-line pb-3">
        <label class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold text-muted">
          Organization
          <select class="ui-field max-w-full sm:max-w-64" value={selectedOrg} onchange={(event) => selectOrganization(event.currentTarget.value)}>
            {#if !organization}<option value={selectedOrg} disabled>Selected organization</option>{/if}
            {#each organizations as org (org.id)}<option value={org.id}>{org.name}</option>{/each}
          </select>
        </label>
      </div>
    {/if}

    {#if loadingWorkspace}
      <p class="py-6 text-sm text-muted" role="status">Loading organization…</p>
    {:else if roleRequired}
      {#key selectedOrg}<AssumeRole organizationId={selectedOrg} />{/key}
    {:else if workspaceError}
      <div class="grid justify-items-start gap-3 py-6">
        <p class="text-sm text-accent" role="alert">{workspaceError}</p>
      </div>
    {:else if organization}
      {#key organization.id}
        {#if view === "members"}
          <Members organizationId={organization.id} {permissions} self={profileUserId} />
        {:else if view === "billing"}
          <Billing organizationId={organization.id} />
        {/if}
        <Premises organizationId={organization.id} organizationName={organization.name} {permissions} settings={organization.settings} bind:view bind:recordingId onchanged={() => loadAccess(selectedOrg)}>
          {#snippet organizationSetup()}
            <div class="flex flex-col gap-6 border-t border-line pt-6">
              <section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="org-details-heading">
                <div>
                  <h2 class="text-2xl" id="org-details-heading">Organization details</h2>
                  {#if organization.slug}<p class="mt-1 text-sm text-muted">Organization ID <span class="font-semibold break-all text-ink">{organization.slug}</span></p>{/if}
                </div>
                {#if can("org.manage")}
                  <form class="grid gap-2" onsubmit={saveOrganizationName} aria-busy={savingName}>
                    <label class="text-sm font-semibold" for="edit-org-name">Organization name</label>
                    <div class="flex flex-wrap items-start gap-2">
                      <input id="edit-org-name" class="ui-field w-full sm:max-w-sm" bind:value={editedName} maxlength="80" required readonly={savingName}
                        oninput={() => { nameNotice = ""; nameError = ""; }} />
                      <button class="ui-button" type="submit" disabled={savingName || editedName.trim() === organization.name}>{savingName ? "Saving…" : "Save name"}</button>
                    </div>
                    {#if nameError}<p class="text-sm text-accent" role="alert">{nameError}</p>{/if}
                    {#if nameNotice}<p class="text-sm text-muted" role="status">{nameNotice}</p>{/if}
                  </form>
                {:else}
                  <p>{organization.name}</p>
                {/if}
              </section>
            </div>
          {/snippet}
        </Premises>
      {/key}
    {/if}
  </div>
{/if}
</div>
