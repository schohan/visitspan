<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import ActivityList, { type Activity } from "./ActivityList.svelte";
  import UserActions from "./UserActions.svelte";
  import { call, day, messageOf, roleLabel } from "@/lib/client";

  type Detail = {
    user: { id: string; name: string; email: string; createdAt: string; suspendedAt: string | null; superadmin: boolean };
    memberships: { organizationId: string; organization: string; role: string; team: string | null; status: string }[];
    signIns: { at: string; ip: string; userAgent: string }[];
    sessions: number;
    about: Activity[];
    by: Activity[];
    canEmail: boolean;
  };

  let { id }: { id: string } = $props();
  let detail = $state<Detail | null>(null);
  let busy = $state(false);
  let notice = $state("");
  let error = $state("");

  async function load() {
    detail = await call<Detail>(`/api/admin/users/${id}`);
    document.title = `${detail.user.name} · Visitspan`;
  }

  async function run(done: string, change: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    notice = error = "";
    try {
      await change();
      notice = done;
    } catch (reason) {
      error = messageOf(reason);
    }
    await load().catch((reason) => { error ||= messageOf(reason); });
    busy = false;
  }

  onMount(() => { load().catch((reason) => { error = messageOf(reason); }); });
</script>

<a class="ui-link justify-self-start text-sm" href="/app/admin/users">← Users</a>
{#if notice}<p class="text-sm" role="status">{notice}</p>{/if}
{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if detail}
  {@const user = detail.user}
  <header class="grid gap-3">
    <div class="min-w-0">
      <h1 class="ui-page-title break-words">{user.name}</h1>
      <p class="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
        <Badge label={user.suspendedAt ? "Suspended" : "Active"} alert={Boolean(user.suspendedAt)} />
        {#if user.superadmin}<Badge label="Superadmin" />{/if}
        <span class="break-all">{user.email}</span> · Joined {day(user.createdAt)}
      </p>
    </div>
    <UserActions {user} canEmail={detail.canEmail} {busy} {run} />
  </header>

  <section class="grid gap-3" aria-labelledby="user-access">
    <h2 class="text-2xl" id="user-access">Access</h2>
    <ul class="ui-panel divide-y divide-line text-sm">
      {#each detail.memberships as item, index (index)}
        <li class="flex flex-wrap items-center justify-between gap-x-4 px-4 py-2">
          <span><a class="ui-link" href={`/app/admin/tenants/${item.organizationId}`}>{item.organization}</a> · {roleLabel(item.role)}{item.team === null ? "" : `, ${item.team} team`}</span>
          <Badge label={item.status} alert={item.status !== "active"} />
        </li>
      {:else}
        <li class="px-4 py-3 text-muted">Not in any tenant.</li>
      {/each}
    </ul>
  </section>

  <section class="grid gap-3" aria-labelledby="user-sign-ins">
    <h2 class="text-2xl" id="user-sign-ins">Recent sign-ins</h2>
    <p class="text-sm text-muted">Signed in now on {detail.sessions} {detail.sessions === 1 ? "device" : "devices"}. Sign-ins are kept for 90 days.</p>
    <ul class="ui-panel divide-y divide-line text-sm">
      {#each detail.signIns as item, index (index)}
        <li class="flex flex-wrap justify-between gap-x-4 px-4 py-2">
          <span class="min-w-0 break-words">{item.userAgent || "Unknown browser"}{item.ip ? ` · ${item.ip}` : ""}</span>
          <time class="text-muted" datetime={item.at}>{new Date(item.at).toLocaleString()}</time>
        </li>
      {:else}
        <li class="px-4 py-3 text-muted">None recorded yet.</li>
      {/each}
    </ul>
  </section>

  <section class="grid gap-3" aria-labelledby="user-about">
    <h2 class="text-2xl" id="user-about">Changes to this person’s access</h2>
    <ActivityList items={detail.about} showOrganization />
  </section>
  <section class="grid gap-3" aria-labelledby="user-by">
    <h2 class="text-2xl" id="user-by">Changes they made</h2>
    <ActivityList items={detail.by} showOrganization />
    <a class="ui-link justify-self-start text-sm" href={`/app/admin/audit#${new URLSearchParams({ person: user.email })}`}>All changes to or by this person</a>
  </section>
{:else if !error}
  <p class="text-sm text-muted" role="status">Loading user…</p>
{/if}
