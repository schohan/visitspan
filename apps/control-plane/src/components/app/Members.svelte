<script lang="ts">
  import { onMount } from "svelte";
  import People, { type Invite, type Member, type Team } from "../members/People.svelte";
  import { call, messageOf } from "@/lib/client";
  import Alert from "../ui/Alert.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Skeleton from "../ui/Skeleton.svelte";

  let { organizationId, permissions, self }: { organizationId: string; permissions: string[]; /** The signed-in person's id. */ self: string } = $props();

  type Page = { items: Member[]; nextCursor: string | null };

  const can = (key: string) => permissions.includes(key);
  const base = $derived(`/api/orgs/${organizationId}`);

  let members = $state<Member[]>([]);
  let nextCursor = $state<string | null>(null);
  let invites = $state<Invite[]>([]);
  let offered = $state<string[]>([]);
  let canEmail = $state(false);
  let teams = $state<Team[]>([]);
  let teamName = $state("");
  let loading = $state(true);
  let busy = $state(false);
  let error = $state("");
  let teamError = $state("");

  /** Loads the members again, at least as many as are shown now. */
  async function loadMembers(atLeast: number) {
    let items: Member[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await call<Page>(`${base}/memberships?${new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) })}`);
      items = [...items, ...page.items];
      cursor = page.nextCursor;
    } while (cursor && items.length < atLeast);
    members = items;
    nextCursor = cursor;
  }

  async function load(atLeast = members.length) {
    await Promise.all([
      can("member.manage") ? loadMembers(atLeast) : null,
      can("member.invite") ? call<{ items: Invite[]; roles: string[]; canEmail: boolean }>(`${base}/invites`).then((body) => { invites = body.items; offered = body.roles; canEmail = body.canEmail; }) : null,
      can("team.view") ? call<{ items: Team[] }>(`${base}/teams?limit=50`).then((body) => { teams = body.items; }) : null,
    ]);
  }

  async function more() {
    busy = true;
    error = "";
    await loadMembers(members.length + 1).catch((reason) => { error = messageOf(reason); });
    busy = false;
  }

  async function createTeam(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    teamError = "";
    try {
      await call(`${base}/teams`, { method: "POST", body: { name: teamName } });
      teamName = "";
      await load();
    } catch (reason) {
      teamError = messageOf(reason);
    }
    busy = false;
  }

  onMount(() => { load().catch((reason) => { error = messageOf(reason); }).finally(() => { loading = false; }); });
</script>

<PageHeader title="Members" />
{#if error}<Alert>{error}</Alert>{/if}
{#if loading}
  <Skeleton label="Loading members" />
{:else}
  <People {organizationId} {members} {invites} {teams} {offered} {self} canManage={can("member.manage")} canInvite={can("member.invite")} {canEmail} changed={() => load()} />
  {#if nextCursor}<button class="ui-button justify-self-start self-start" type="button" disabled={busy} onclick={more}>Show more people</button>{/if}

  <section class="grid gap-3" aria-labelledby="teams-heading">
    <h2 class="text-2xl" id="teams-heading">Teams</h2>
    {#if teamError}<Alert>{teamError}</Alert>{/if}
    <ul class="grid gap-2">
      {#each teams as team (team.id)}<li class="ui-panel px-4 py-3 text-sm">{team.name}</li>{/each}
    </ul>
    {#if can("team.create")}
      <form class="flex flex-wrap items-end gap-3" onsubmit={createTeam}>
        <label class="grid min-w-0 gap-1 text-sm font-semibold">Team name
          <input class="ui-field sm:w-72" bind:value={teamName} maxlength="80" required />
        </label>
        <button class="ui-button" type="submit" disabled={busy}>Add team</button>
      </form>
    {/if}
  </section>
{/if}
