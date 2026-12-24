<script lang="ts">
  import { onMount } from "svelte";
  import { call, messageOf, roleLabel } from "@/lib/client";

  type Entry = {
    id: string; at: string; action: string; by: string; assumedRole: string | null; viaApiKey: boolean;
    organization: string | null; organizationId: string | null; about: string | null; resourceType: string; resourceId: string;
    valuesHidden: boolean; changes: { field: string; before: string | null; after: string | null }[];
    ip: string; userAgent: string; requestId: string;
  };
  type Page = { items: Entry[]; actions: string[]; nextCursor: string | null };

  const none = { tenant: "", person: "", action: "", from: "", to: "" };

  let filters = $state({ ...none });
  /** The filters behind the list on screen, so Show more continues the same search. */
  let searched = { ...none };
  let items = $state<Entry[]>([]);
  let actions = $state<string[]>([]);
  let nextCursor = $state<string | null>(null);
  let loading = $state(true);
  let error = $state("");
  let latest = 0;

  /** The start of a day where the reader is, `add` days later. */
  function startOf(date: string, add = 0): string {
    const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
    return new Date(year, month - 1, day + add).toISOString();
  }

  async function load(cursor: string | null = null) {
    const request = ++latest;
    loading = true;
    error = "";
    if (!cursor) {
      searched = { ...filters };
      // After the #, so names and emails stay out of server logs of page addresses.
      const kept = new URLSearchParams(Object.entries(searched).filter(([, value]) => value)).toString();
      history.replaceState(history.state, "", kept ? `#${kept}` : location.pathname);
    }
    try {
      const { tenant, person, action, from, to } = searched;
      const params = new URLSearchParams({ limit: "50", tenant, person, action });
      if (from) params.set("from", startOf(from));
      if (to) params.set("before", startOf(to, 1));
      if (cursor) params.set("cursor", cursor);
      const page = await call<Page>(`/api/admin/audit?${params}`);
      if (request !== latest) return;
      items = cursor ? [...items, ...page.items] : page.items;
      actions = page.actions;
      nextCursor = page.nextCursor;
    } catch (reason) {
      if (request !== latest) return;
      error = messageOf(reason);
      if (!cursor) { items = []; nextCursor = null; }
    } finally {
      if (request === latest) loading = false;
    }
  }

  function clear() {
    filters = { ...none };
    void load();
  }

  onMount(() => {
    const given = new URLSearchParams(location.hash.slice(1));
    filters = {
      tenant: given.get("tenant") ?? "", person: given.get("person") ?? "", action: given.get("action") ?? "",
      from: given.get("from") ?? "", to: given.get("to") ?? "",
    };
    void load();
  });
</script>

<div>
  <h1 class="ui-page-title">Audit</h1>
  <p class="mt-2 text-muted">Every recorded change, newest first. Select one to see what changed.</p>
</div>

<form class="flex flex-wrap items-end gap-3" role="search" onsubmit={(event) => { event.preventDefault(); void load(); }}>
  <label class="grid min-w-0 gap-1 text-sm font-semibold">Tenant
    <input class="ui-field sm:w-52" type="search" placeholder="Name or ID" maxlength="100" bind:value={filters.tenant} />
  </label>
  <label class="grid min-w-0 gap-1 text-sm font-semibold">Person
    <input class="ui-field sm:w-52" type="search" placeholder="Name or email" maxlength="100" bind:value={filters.person} />
  </label>
  <label class="grid gap-1 text-sm font-semibold">Action
    <select class="ui-field" bind:value={filters.action} onchange={() => load()}>
      <option value="">All</option>
      {#if filters.action && !actions.includes(filters.action)}<option value={filters.action}>{filters.action}</option>{/if}
      {#each actions as action (action)}<option value={action}>{action}</option>{/each}
    </select>
  </label>
  <label class="grid gap-1 text-sm font-semibold">From
    <input class="ui-field" type="date" max={filters.to || undefined} bind:value={filters.from} />
  </label>
  <label class="grid gap-1 text-sm font-semibold">To
    <input class="ui-field" type="date" min={filters.from || undefined} bind:value={filters.to} />
  </label>
  <button class="ui-button" type="submit">Search</button>
  {#if Object.values(filters).some(Boolean)}<button class="ui-button" type="button" onclick={clear}>Clear</button>{/if}
</form>

{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if items.length > 0}
  <ul class="ui-panel divide-y divide-line text-sm" aria-label="Changes">
    {#each items as item (item.id)}
      <li>
        <details>
          <summary class="cursor-pointer px-4 py-3">
            <span class="font-semibold">{item.action}</span>{item.about && item.about !== item.by ? ` · ${item.about}` : ""}
            <span class="mt-1 flex flex-wrap justify-between gap-x-4 text-muted">
              <span class="min-w-0 break-words">{item.by}{item.assumedRole ? ` as ${roleLabel(item.assumedRole)}` : ""}{item.viaApiKey ? " with an API key" : ""} · {item.organization ?? (item.organizationId ? "Deleted tenant" : "Platform")}</span>
              <time datetime={item.at}>{new Date(item.at).toLocaleString()}</time>
            </span>
          </summary>
          <div class="grid gap-3 border-t border-line bg-[var(--ui-surface-subtle)] px-4 py-3">
            {#if item.changes.length === 0}
              <p class="text-muted">No field values were recorded.</p>
            {:else if item.valuesHidden}
              <p>Fields recorded: {item.changes.map((change) => change.field).join(", ")}</p>
              <p class="text-muted">Values stay hidden, because they belong to the tenant’s workspace.</p>
            {:else}
              <div class="overflow-x-auto">
                <table class="w-full min-w-[32rem] text-left">
                  <thead class="text-xs tracking-wide text-muted uppercase"><tr><th class="py-1 pr-4">Field</th><th class="py-1 pr-4">Before</th><th class="py-1">After</th></tr></thead>
                  <tbody class="align-top">
                    {#each item.changes as change (change.field)}
                      <tr><th class="py-1 pr-4 font-semibold">{change.field}</th><td class="py-1 pr-4 break-all">{change.before ?? "–"}</td><td class="py-1 break-all">{change.after ?? "–"}</td></tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
            <p class="break-all text-muted">{item.resourceType} {item.resourceId}{item.ip ? ` · ${item.ip}` : ""}{item.userAgent ? ` · ${item.userAgent}` : ""}{item.requestId ? ` · Request ${item.requestId}` : ""}</p>
            {#if item.organizationId && item.organization}<a class="ui-link justify-self-start" href={`/app/admin/tenants/${item.organizationId}`}>Open {item.organization}</a>{/if}
          </div>
        </details>
      </li>
    {/each}
  </ul>
{:else if !loading && !error}
  <p class="text-muted">No changes match.</p>
{/if}

{#if loading}<p class="text-sm text-muted" role="status">Loading changes…</p>
{:else if nextCursor}<button class="ui-button justify-self-start" type="button" onclick={() => load(nextCursor)}>Show more</button>{/if}
