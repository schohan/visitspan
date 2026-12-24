<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import OrganizationForm from "./OrganizationForm.svelte";
  import Billing from "./Billing.svelte";
  import Premises from "./Premises.svelte";
  import { landingView, placeHref, readPlace, views, viewsFor, type View } from "@/lib/navigation/views";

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
  type Team = { id: string; name: string };
  type Membership = { id: string; role: string; status: string; teamId: string | null };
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
  let permissions = $state<string[]>([]);
  let teams = $state<Team[]>([]);
  let memberships = $state<Membership[]>([]);
  let notice = $state("");
  let error = $state("");
  let profileUserId = "";
  let superadmin = $state(false);
  let hasHomeOrganization = $state(false);
  let creating = $state(false);
  let setupFocused = $state(false);
  let adminInvitePath = $state("");
  let editedName = $state("");
  let nameError = $state("");
  let nameNotice = $state("");
  let savingName = $state(false);
  let teamName = $state("");
  let inviteEmail = $state("");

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
      const profile = await read<{ user: { id: string }; organization: Organization | null; superadmin: boolean }>("/api/me", signal);
      const items: Organization[] = [];
      if (profile.superadmin) {
        let cursor: string | null = null;
        do {
          const params = new URLSearchParams({ limit: "50" });
          if (cursor) params.set("cursor", cursor);
          const page = await read<{ items: Organization[]; nextCursor: string | null }>(`/api/admin/orgs?${params}`, signal);
          items.push(...page.items);
          cursor = page.nextCursor;
        } while (cursor);
      } else if (profile.organization) {
        items.push(profile.organization);
      }
      if (signal?.aborted) return;
      profileUserId = profile.user.id;
      superadmin = profile.superadmin;
      hasHomeOrganization = Boolean(profile.organization);
      organizations = items;
      if (!selectedOrg) selectedOrg = profile.organization?.id ?? items[0]?.id ?? "";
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

  async function loadAdmin() {
    const id = selectedOrg;
    const [teamResponse, memberResponse] = await Promise.all([
      fetch(`/api/orgs/${id}/teams`),
      can("member.manage") ? fetch(`/api/orgs/${id}/memberships`) : null,
    ]);
    const teamBody = teamResponse.ok ? await teamResponse.json() : null;
    const memberBody = memberResponse?.ok ? await memberResponse.json() : null;
    if (id === selectedOrg && view === "setup") {
      teams = teamBody?.items ?? [];
      memberships = memberBody?.items ?? [];
    }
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
    void loadAccess(id, controller.signal).catch((reason: Error) => {
      if (!controller.signal.aborted) workspaceError = reason.message;
    }).finally(() => {
      if (!controller.signal.aborted) loadingWorkspace = false;
    });
    return () => controller.abort();
  });

  $effect(() => {
    if (loadingProfile || loadingWorkspace || !selectedOrg || workspaceError || view !== "setup") return;
    void loadAdmin().catch(() => { error = "Could not load organization settings."; });
  });

  $effect(() => {
    const id = selectedOrg;
    const video = recordingId;
    const currentView = view;
    if (loadingProfile || loadingWorkspace || workspaceError || !id) return;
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
    creating = false;
    if (place.org) selectOrganization(place.org);
    recordingId = place.video;
    view = next;
  }

  function openView(event: MouseEvent, id: View) {
    // Leave a new tab or window to the browser.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    view = id;
  }

  function selectOrganization(id: string) {
    if (id === selectedOrg) return;
    loadingWorkspace = true;
    selectedOrg = id;
    recordingId = "";
    teams = [];
    memberships = [];
    error = "";
    notice = "";
    teamName = "";
    inviteEmail = "";
    adminInvitePath = "";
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
    invite: { acceptPath: string } | null;
  }) {
    selectOrganization(result.organization.id);
    organizations = [...organizations, result.organization].sort((a, b) => a.name.localeCompare(b.name));
    if (result.membership?.userId === profileUserId) hasHomeOrganization = true;
    adminInvitePath = result.invite?.acceptPath ?? "";
    needsLanding = false;
    view = "setup";
    setupFocused = true;
    creating = false;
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

  async function createTeam(event: SubmitEvent) {
    event.preventDefault();
    if (!organization) return;
    error = "";
    const response = await fetch(`/api/orgs/${organization.id}/teams`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: teamName }),
    });
    const body = await response.json();
    if (!response.ok) {
      error = body.error ?? "Could not create the team";
      return;
    }
    teamName = "";
    await loadAdmin();
  }

  async function invite(event: SubmitEvent) {
    event.preventDefault();
    if (!organization) return;
    error = "";
    notice = "";
    const response = await fetch(`/api/orgs/${organization.id}/invites`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: "org_member" }),
    });
    const body = await response.json();
    if (!response.ok) {
      error = body.error ?? "Could not create the invite";
      return;
    }
    inviteEmail = "";
    notice = `Share this path: ${body.invite.acceptPath}`;
  }

  async function setMembership(id: string, action: string) {
    if (!organization) return;
    error = "";
    const response = await fetch(`/api/orgs/${organization.id}/memberships/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      error = body.error ?? "Could not update the membership";
      return;
    }
    await loadAdmin();
  }

</script>

<svelte:window onpopstate={restorePlace} />

<div class="pt-4" data-help={creating || (!loadingProfile && !selectedOrg) ? "new-organization" : view}>
{#if error}
  <p class="mb-4 text-sm text-accent" role="alert">{error}</p>
{/if}

{#if profileError}
  <p class="text-sm text-accent" role="alert">{profileError}</p>
  <button class="mt-2 ui-link text-sm" type="button" onclick={() => loadProfile()}>Try again</button>
{:else if loadingProfile}
  <p class="text-sm text-stone-600" role="status">Loading workspace…</p>
{:else if creating || !selectedOrg}
  <OrganizationForm {superadmin} requiresAnotherAdmin={hasHomeOrganization} oncreated={openCreatedOrganization}
    oncancel={selectedOrg ? async () => {
      creating = false;
      await tick();
      document.getElementById("new-organization")?.focus();
    } : undefined} />
{:else}
  <div class="flex flex-col gap-6 sm:gap-8">
    <div class="flex min-w-0 flex-col gap-x-6 border-b border-line lg:flex-row lg:justify-between">
      <nav class="flex min-h-11 min-w-0 flex-wrap gap-x-5 sm:gap-x-7" aria-label="Workspace">
        {#if !loadingWorkspace && !workspaceError}
          {#each viewsFor(permissions) as item (item.id)}
            <a class="ui-tab" href={placeHref(selectedOrg, item.id)} aria-current={view === item.id ? "page" : undefined}
              onclick={(event) => openView(event, item.id)}>{item.label}</a>
          {/each}
        {/if}
      </nav>
      <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-line py-2 lg:border-0 lg:pt-0">
        <label class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold text-muted">
          Organization
          <select class="ui-field max-w-full sm:max-w-64" value={selectedOrg} onchange={(event) => selectOrganization(event.currentTarget.value)}>
            {#if !organization}<option value={selectedOrg} disabled>Selected organization</option>{/if}
            {#each organizations as org (org.id)}<option value={org.id}>{org.name}</option>{/each}
          </select>
        </label>
        {#if superadmin}
          <button id="new-organization" class="ui-button" type="button" onclick={() => (creating = true)}>New organization</button>
          <a class="ui-button" href="/app/admin/plans">Site and plans</a>
        {/if}
      </div>
    </div>

    {#if loadingWorkspace}
      <p class="py-6 text-sm text-muted" role="status">Loading organization…</p>
    {:else if workspaceError}
      <div class="grid justify-items-start gap-3 py-6">
        <p class="text-sm text-accent" role="alert">{workspaceError}</p>
      </div>
    {:else if organization}
      {#key organization.id}
        <Premises organizationId={organization.id} organizationName={organization.name} {permissions} settings={organization.settings} bind:view bind:recordingId onchanged={() => loadAccess(selectedOrg)}>
          {#snippet organizationInvite()}
            {#if adminInvitePath}
              <section class="ui-panel grid gap-2 bg-[var(--ui-surface-subtle)] p-5 sm:p-6" aria-labelledby="new-admin-invite-label">
                <label id="new-admin-invite-label" class="font-semibold" for="new-admin-invite">Administrator invite link</label>
                <p class="text-sm text-muted">Copy this link and share it with the administrator.</p>
                <input id="new-admin-invite" class="ui-field w-full max-w-2xl" value={new URL(adminInvitePath, location.origin).href} readonly onfocus={(event) => event.currentTarget.select()} />
              </section>
            {/if}
          {/snippet}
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

              <section class="flex flex-col gap-3">
                <h2 class="text-2xl">Teams</h2>
                <ul class="flex flex-col gap-2">
                  {#each teams as team (team.id)}
                    <li class="ui-panel px-4 py-3">{team.name}</li>
                  {/each}
                </ul>
                {#if can("team.create")}
                  <form class="flex gap-2" onsubmit={createTeam}>
                    <input class="min-w-0 flex-1 ui-field" aria-label="Team name" placeholder="Team name" bind:value={teamName} required />
                    <button class="ui-button ui-button--primary" type="submit">Add team</button>
                  </form>
                {/if}
              </section>

              {#if can("member.invite")}
                <section class="flex flex-col gap-3">
                  <h2 class="text-2xl">Invite</h2>
                  <form class="flex gap-2" onsubmit={invite}>
                    <input class="min-w-0 flex-1 ui-field" type="email" aria-label="Email" placeholder="Email" bind:value={inviteEmail} required />
                    <button class="ui-button ui-button--primary" type="submit">Invite member</button>
                  </form>
                  {#if notice}
                    <p class="text-sm">{notice}</p>
                  {/if}
                </section>
              {/if}

              {#if can("member.manage")}
                <section class="flex flex-col gap-3">
                  <h2 class="text-2xl">Members</h2>
                  <ul class="flex flex-col gap-2">
                    {#each memberships as membership (membership.id)}
                      <li class="flex items-center justify-between ui-panel px-4 py-3 text-sm">
                        <span>{membership.role} · {membership.status}{membership.teamId ? " · team" : ""}</span>
                        {#if membership.status === "active"}
                          <button class="ui-link" type="button" onclick={() => setMembership(membership.id, "deactivate")}>Deactivate</button>
                        {:else if membership.status === "deactivated"}
                          <button class="ui-link" type="button" onclick={() => setMembership(membership.id, "reactivate")}>Reactivate</button>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                </section>
              {/if}

              {#if can("billing.manage")}
                <Billing organizationId={organization.id} />
              {/if}

            </div>
          {/snippet}
        </Premises>
      {/key}
    {/if}
  </div>
{/if}
</div>
