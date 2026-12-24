<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import { call, day, messageOf, roleLabel } from "@/lib/client";

  type User = {
    id: string; name: string; email: string; createdAt: string; suspendedAt: string | null; superadmin: boolean;
    membership: { organizationId: string; organization: string; role: string; status: string } | null;
  };
  type Page = { items: User[]; nextCursor: string | null; canEmail: boolean };

  let items = $state<User[]>([]);
  let nextCursor = $state<string | null>(null);
  let canEmail = $state(false);
  let query = $state("");
  let status = $state("");
  let loading = $state(true);
  let busy = $state(false);
  let notice = $state("");
  let error = $state("");
  let latest = 0;

  async function load(cursor: string | null = null) {
    const request = ++latest;
    loading = true;
    error = "";
    try {
      const params = new URLSearchParams({ limit: "50", q: query, status });
      if (cursor) params.set("cursor", cursor);
      const page = await call<Page>(`/api/admin/users?${params}`);
      if (request !== latest) return;
      items = cursor ? [...items, ...page.items] : page.items;
      nextCursor = page.nextCursor;
      canEmail = page.canEmail;
    } catch (reason) {
      if (request === latest) error = messageOf(reason);
    } finally {
      if (request === latest) loading = false;
    }
  }

  async function act(user: User, action: string, done: string, warning: string) {
    if (busy || (warning && !confirm(warning))) return;
    busy = true;
    notice = error = "";
    try {
      const result = await call<{ user: { suspendedAt: string | null; superadmin: boolean } }>(`/api/admin/users/${user.id}`, { method: "POST", body: { action } });
      items = items.map((item) => item.id === user.id ? { ...item, suspendedAt: result.user.suspendedAt, superadmin: result.user.superadmin } : item);
      notice = done;
    } catch (reason) {
      error = messageOf(reason);
    } finally {
      busy = false;
    }
  }

  onMount(() => void load());
</script>

<div>
  <h1 class="ui-page-title">Users</h1>
  <p class="mt-2 text-muted">Everyone with an account. To add someone, <a class="ui-link" href="/app/admin/tenants">open a tenant</a> and invite them.</p>
</div>

<form class="flex flex-wrap items-end gap-3" role="search" onsubmit={(event) => { event.preventDefault(); void load(); }}>
  <label class="grid min-w-0 gap-1 text-sm font-semibold">Search
    <input class="ui-field sm:w-72" type="search" placeholder="Name or email" maxlength="100" bind:value={query} />
  </label>
  <label class="grid gap-1 text-sm font-semibold">Status
    <select class="ui-field" bind:value={status} onchange={() => load()}>
      <option value="">All</option>
      <option value="active">Active</option>
      <option value="suspended">Suspended</option>
    </select>
  </label>
  <button class="ui-button" type="submit">Search</button>
</form>

{#if notice}<p class="text-sm" role="status">{notice}</p>{/if}
{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if items.length > 0}
  <div class="ui-panel overflow-x-auto">
    <table class="w-full min-w-[48rem] text-left text-sm">
      <thead class="border-b border-line text-xs tracking-wide text-muted uppercase">
        <tr><th class="px-4 py-3">Person</th><th class="px-4 py-3">Tenant</th><th class="px-4 py-3">Account</th><th class="px-4 py-3">Joined</th><th class="px-4 py-3">Actions</th></tr>
      </thead>
      <tbody class="divide-y divide-line">
        {#each items as user (user.id)}
          <tr>
            <td class="px-4 py-3"><span class="font-semibold">{user.name}</span><span class="block text-muted">{user.email}</span></td>
            <td class="px-4 py-3">
              {#if user.membership}
                <a class="ui-link" href={`/app/admin/tenants/${user.membership.organizationId}`}>{user.membership.organization}</a>
                <span class="block text-muted">{roleLabel(user.membership.role)}{user.membership.status === "active" ? "" : ` · ${user.membership.status}`}</span>
              {:else}<span class="text-muted">None</span>{/if}
            </td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap gap-1">
                <Badge label={user.suspendedAt ? "Suspended" : "Active"} alert={Boolean(user.suspendedAt)} />
                {#if user.superadmin}<Badge label="Superadmin" />{/if}
              </div>
            </td>
            <td class="px-4 py-3">{day(user.createdAt)}</td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap gap-x-4">
                {#if user.suspendedAt}
                  <button class="ui-link" type="button" disabled={busy} onclick={() => act(user, "reactivate", `${user.email} can sign in again.`, "")}>Reactivate</button>
                {:else}
                  {#if !user.superadmin}
                    <button class="ui-link" type="button" disabled={busy} onclick={() => act(user, "suspend", `${user.email} is suspended and signed out.`,
                      `Suspend ${user.email}? They are signed out now and cannot sign in. API keys and folder connections they created stop working too.`)}>Suspend</button>
                  {/if}
                  <button class="ui-link" type="button" disabled={busy} onclick={() => act(user, "sign_out", `${user.email} is signed out on every device.`, `Sign ${user.email} out on every device?`)}>Sign out</button>
                  {#if canEmail}
                    <button class="ui-link" type="button" disabled={busy} onclick={() => act(user, "reset_password", `Reset link requested for ${user.email}.`, `Email a password reset link to ${user.email}?`)}>Reset password</button>
                  {/if}
                  {#if user.superadmin}
                    <button class="ui-link" type="button" disabled={busy} onclick={() => act(user, "remove_superadmin", `${user.email} is no longer a superadmin.`,
                      `Remove superadmin from ${user.email}? They lose the Platform pages now. Their account and any organization role stay.`)}>Remove superadmin</button>
                  {:else}
                    <button class="ui-link" type="button" disabled={busy} onclick={() => act(user, "add_superadmin", `${user.email} is now a superadmin.`,
                      `Make ${user.email} a superadmin? They can then manage every tenant and user, including you.`)}>Make superadmin</button>
                  {/if}
                {/if}
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{:else if !loading && !error}
  <p class="text-muted">No users match.</p>
{/if}

{#if loading}<p class="text-sm text-muted" role="status">Loading users…</p>
{:else if nextCursor}<button class="ui-button justify-self-start" type="button" onclick={() => load(nextCursor)}>Show more</button>{/if}
