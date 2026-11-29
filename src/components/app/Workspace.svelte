<script lang="ts">
  import { onMount, untrack } from "svelte";
  import Premises from "./Premises.svelte";

  type Organization = {
    id: string;
    name: string;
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

  type View = "review" | "activity" | "recordings" | "setup";
  let { initialOrg, initialRecording, initialView }: { initialOrg: string; initialRecording: string; initialView: string } = $props();

  let selectedOrg = $state(untrack(() => initialOrg.toLowerCase()));
  let recordingId = $state(untrack(() => initialRecording.toLowerCase()));
  let view = $state<View>(untrack(() => parseView(initialView)));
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
  let orgName = $state("");
  let orgSlug = $state("");
  let teamName = $state("");
  let inviteEmail = $state("");
  let checkoutMessage = $state("");

  const can = (key: string) => permissions.includes(key);

  function parseView(value: string): View {
    return value === "activity" || value === "recordings" || value === "setup" ? value : "review";
  }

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
      const profile = await read<{ organization: Organization | null; superadmin: boolean }>("/api/me", signal);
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
      const { organization } = await read<{ organization: Organization }>(`${path}/processing?limit=1`, signal);
      access = { organization, permissions: [] };
    } else {
      throw new Error(body.error ?? "Could not load the organization.");
    }
    if (signal?.aborted || selectedOrg !== id) return;
    organizations = [...organizations.filter((item) => item.id !== id), access.organization]
      .sort((left, right) => left.name.localeCompare(right.name));
    permissions = access.permissions;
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
    if (loadingProfile || !id) return;
    const url = new URL(location.href);
    url.searchParams.set("org", id);
    if (video) url.searchParams.set("video", video);
    else url.searchParams.delete("video");
    if (currentView !== "review") url.searchParams.set("view", currentView);
    else url.searchParams.delete("view");
    if (url.href !== location.href) history.replaceState(history.state, "", url);
  });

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
    checkoutMessage = "";
    view = "review";
  }

  async function createOrg(event: SubmitEvent) {
    event.preventDefault();
    notice = "";
    error = "";
    const response = await fetch("/api/orgs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: orgName, slug: orgSlug }),
    });
    const body = await response.json();
    if (!response.ok) {
      error = body.error ?? "Could not create the organization";
      return;
    }
    orgName = "";
    orgSlug = "";
    await loadProfile();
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

  async function checkout() {
    if (!organization) return;
    checkoutMessage = "";
    const response = await fetch(`/api/orgs/${organization.id}/billing/checkout`, { method: "POST" });
    const body = await response.json();
    checkoutMessage = body.error ?? "Checkout did not start";
  }

</script>

{#if error}
  <p class="mb-4 text-sm text-accent" role="alert">{error}</p>
{/if}

{#if profileError}
  <p class="text-sm text-accent" role="alert">{profileError}</p>
  <button class="mt-2 text-sm underline" type="button" onclick={() => loadProfile()}>Try again</button>
{:else if loadingProfile}
  <p class="text-sm text-stone-600" role="status">Loading workspace…</p>
{:else if !selectedOrg}
  <form class="flex flex-col gap-3 rounded-2xl border border-line bg-panel p-6" onsubmit={createOrg}>
    <h1 class="text-3xl">Create your organization</h1>
    <label class="flex flex-col gap-1 text-sm">
      Name
      <input class="rounded-md border border-line px-3 py-2" bind:value={orgName} required />
    </label>
    <label class="flex flex-col gap-1 text-sm">
      Slug
      <input class="rounded-md border border-line px-3 py-2" bind:value={orgSlug} pattern={"[a-z0-9]+(?:-[a-z0-9]+)*"} required />
    </label>
    <button class="w-fit rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Create</button>
  </form>
{:else}
  <div class="flex flex-col gap-5">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-[clamp(2rem,4vw,2.75rem)] leading-tight">People flow</h1>
        <p class="mt-1 text-sm text-stone-600">Review camera footage and see when people entered or exited.</p>
      </div>
      <label class="grid w-full gap-1 text-xs font-semibold text-stone-600 sm:w-56">
        Organization
        <select class="min-h-10 w-full rounded-lg border border-line bg-panel px-3 text-sm font-medium text-ink" value={selectedOrg} onchange={(event) => selectOrganization(event.currentTarget.value)}>
          {#if !organization}<option value={selectedOrg} disabled>Selected organization</option>{/if}
          {#each organizations as org (org.id)}<option value={org.id}>{org.name}</option>{/each}
        </select>
      </label>
    </header>

    {#if loadingWorkspace}
      <p class="text-sm text-stone-600" role="status">Loading organization…</p>
    {:else if workspaceError}
      <p class="text-sm text-accent" role="alert">{workspaceError}</p>
    {:else if organization}
      {#key organization.id}
        <Premises organizationId={organization.id} {permissions} settings={organization.settings} bind:view bind:recordingId onchanged={() => loadAccess(selectedOrg)}>
          {#snippet organizationSetup()}
            <div class="flex flex-col gap-6 border-t border-line pt-6">
              <h2 class="text-2xl">Organization settings</h2>
              <p class="text-sm text-stone-600">{[organization.name, organization.plan, organization.status].filter(Boolean).join(" · ")}</p>

              <section class="flex flex-col gap-3">
                <h2 class="text-2xl">Teams</h2>
                <ul class="flex flex-col gap-2">
                  {#each teams as team (team.id)}
                    <li class="rounded-xl border border-line bg-panel px-4 py-3">{team.name}</li>
                  {/each}
                </ul>
                {#if can("team.create")}
                  <form class="flex gap-2" onsubmit={createTeam}>
                    <input class="min-w-0 flex-1 rounded-md border border-line px-3 py-2" aria-label="Team name" placeholder="Team name" bind:value={teamName} required />
                    <button class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Add team</button>
                  </form>
                {/if}
              </section>

              {#if can("member.invite")}
                <section class="flex flex-col gap-3">
                  <h2 class="text-2xl">Invite</h2>
                  <form class="flex gap-2" onsubmit={invite}>
                    <input class="min-w-0 flex-1 rounded-md border border-line px-3 py-2" type="email" aria-label="Email" placeholder="Email" bind:value={inviteEmail} required />
                    <button class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="submit">Invite member</button>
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
                      <li class="flex items-center justify-between rounded-xl border border-line bg-panel px-4 py-3 text-sm">
                        <span>{membership.role} · {membership.status}{membership.teamId ? " · team" : ""}</span>
                        {#if membership.status === "active"}
                          <button class="underline" type="button" onclick={() => setMembership(membership.id, "deactivate")}>Deactivate</button>
                        {:else if membership.status === "deactivated"}
                          <button class="underline" type="button" onclick={() => setMembership(membership.id, "reactivate")}>Reactivate</button>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                </section>
              {/if}

              {#if can("billing.manage")}
                <section class="flex flex-col gap-2">
                  <h2 class="text-2xl">Billing</h2>
                  <p class="text-sm text-stone-600">Checkout stays off until billing is configured.</p>
                  <button class="w-fit rounded-full border border-line px-4 py-2 text-sm" type="button" onclick={checkout}>Start checkout</button>
                  {#if checkoutMessage}
                    <p class="text-sm">{checkoutMessage}</p>
                  {/if}
                </section>
              {/if}

            </div>
          {/snippet}
        </Premises>
      {/key}
    {/if}
  </div>
{/if}
