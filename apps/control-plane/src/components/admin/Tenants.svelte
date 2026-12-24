<script lang="ts">
  import { onMount, tick } from "svelte";
  import OrganizationForm from "../app/OrganizationForm.svelte";
  import Badge from "../ui/Badge.svelte";
  import CopyLink from "../ui/CopyLink.svelte";
  import { call, day, messageOf } from "@/lib/client";

  type Tenant = { id: string; name: string; slug: string; plan: string; status: string; createdAt: string; seats: number; maxSeats: number };
  type Page = { items: Tenant[]; nextCursor: string | null };
  type Created = { organization: { id: string; name: string }; invite: { acceptPath: string } | null };

  let items = $state<Tenant[]>([]);
  let nextCursor = $state<string | null>(null);
  let query = $state("");
  let status = $state("");
  let loading = $state(true);
  let error = $state("");
  let creating = $state(false);
  let created = $state<Created | null>(null);
  let latest = 0;

  async function load(cursor: string | null = null) {
    const request = ++latest;
    loading = true;
    error = "";
    try {
      const params = new URLSearchParams({ limit: "50", q: query, status });
      if (cursor) params.set("cursor", cursor);
      const page = await call<Page>(`/api/admin/orgs?${params}`);
      if (request !== latest) return;
      items = cursor ? [...items, ...page.items] : page.items;
      nextCursor = page.nextCursor;
    } catch (reason) {
      if (request === latest) error = messageOf(reason);
    } finally {
      if (request === latest) loading = false;
    }
  }

  async function closeForm() {
    creating = false;
    await tick();
    document.getElementById("new-tenant")?.focus();
  }

  onMount(() => {
    // The navigation links straight to the form.
    const url = new URL(location.href);
    creating = url.searchParams.has("new");
    url.searchParams.delete("new");
    if (creating) history.replaceState(history.state, "", url);
    void load();
  });
</script>

{#if creating}
  <OrganizationForm superadmin requiresAnotherAdmin oncancel={closeForm}
    oncreated={(result) => { created = result; void closeForm(); void load(); }} />
{:else}
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h1 class="ui-page-title">Tenants</h1>
    <button id="new-tenant" class="ui-button ui-button--primary" type="button" onclick={() => { created = null; creating = true; }}>New tenant</button>
  </div>

  {#if created}
    <div class="grid gap-3" role="status">
      <p>{created.organization.name} is ready. <a class="ui-link" href={`/app/admin/tenants/${created.organization.id}`}>Open tenant</a></p>
      {#if created.invite}
        <CopyLink label="Administrator invite link" hint="Copy this link now and send it to the administrator. It is shown once and works for 7 days." path={created.invite.acceptPath} />
      {:else}
        <p class="text-sm text-muted">The administrator already had an account, so they can open it now.</p>
      {/if}
    </div>
  {/if}

  <form class="flex flex-wrap items-end gap-3" role="search" onsubmit={(event) => { event.preventDefault(); void load(); }}>
    <label class="grid min-w-0 gap-1 text-sm font-semibold">Search
      <input class="ui-field sm:w-72" type="search" placeholder="Name or organization ID" maxlength="100" bind:value={query} />
    </label>
    <label class="grid gap-1 text-sm font-semibold">Status
      <select class="ui-field" bind:value={status} onchange={() => load()}>
        <option value="">All</option>
        <option value="active">Active</option>
        <option value="suspended">Suspended</option>
        <option value="deactivated">Deactivated</option>
      </select>
    </label>
    <button class="ui-button" type="submit">Search</button>
  </form>

  {#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

  {#if items.length > 0}
    <div class="ui-panel overflow-x-auto">
      <table class="w-full min-w-[48rem] text-left text-sm">
        <thead class="border-b border-line text-xs tracking-wide text-muted uppercase">
          <tr><th class="px-4 py-3">Name</th><th class="px-4 py-3">Status</th><th class="px-4 py-3">Plan</th><th class="px-4 py-3">Seats</th><th class="px-4 py-3">Created</th><th class="px-4 py-3">Actions</th></tr>
        </thead>
        <tbody class="divide-y divide-line">
          {#each items as item (item.id)}
            <tr>
              <td class="px-4 py-3"><a class="ui-link" href={`/app/admin/tenants/${item.id}`}>{item.name}</a><span class="block text-muted">{item.slug}</span></td>
              <td class="px-4 py-3"><Badge label={item.status} alert={item.status !== "active"} /></td>
              <td class="px-4 py-3 capitalize">{item.plan}</td>
              <td class="px-4 py-3">{item.seats} of {item.maxSeats}</td>
              <td class="px-4 py-3">{day(item.createdAt)}</td>
              <td class="px-4 py-3">
                {#if item.status === "active"}<a class="ui-link whitespace-nowrap" href={`/app?org=${item.id}`} aria-label={`Assume role in ${item.name}`}>Assume role</a>{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else if !loading && !error}
    <p class="text-muted">No tenants match.</p>
  {/if}

  {#if loading}<p class="text-sm text-muted" role="status">Loading tenants…</p>
  {:else if nextCursor}<button class="ui-button justify-self-start" type="button" onclick={() => load(nextCursor)}>Show more</button>{/if}
{/if}
