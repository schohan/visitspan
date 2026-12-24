<script lang="ts">
  import { onMount } from "svelte";
  import { call, messageOf, startOfDay } from "@/lib/client";

  type Line = {
    at: string; service: string; level: string; message: string; call: string; status: number | null; ms: number | null;
    organizationId: string | null; organization: string | null; person: string | null; requestId: string | null; jobId: string | null;
    details: { name: string; value: string }[];
  };
  type Page = { items: Line[]; nextCursor: string | null; searchedTo: string | null };

  const none = { request: "", tenant: "", person: "", level: "", service: "", from: "", to: "" };
  const services: Record<string, string> = { web: "Web app", worker: "Video worker", reporting: "WhatsApp replies" };
  const levels: Record<string, string> = { error: "Error", critical: "Error", warning: "Warning" };

  let filters = $state({ ...none });
  /** The filters behind the list on screen, so Show more continues the same search. */
  let searched = $state({ ...none });
  let items = $state<Line[]>([]);
  let nextCursor = $state<string | null>(null);
  let searchedTo = $state<string | null>(null);
  let loading = $state(true);
  let error = $state("");
  let latest = 0;

  async function load(cursor: string | null = null) {
    const request = ++latest;
    loading = true;
    error = "";
    searchedTo = null;
    if (!cursor) {
      searched = { ...filters };
      // After the #, so names and emails stay out of these same logs.
      const kept = new URLSearchParams(Object.entries(searched).filter(([, value]) => value)).toString();
      history.replaceState(history.state, "", kept ? `#${kept}` : location.pathname);
    }
    try {
      const { from, to, ...rest } = searched;
      const params = new URLSearchParams({ limit: "50", ...rest });
      if (from) params.set("from", startOfDay(from));
      if (to) params.set("before", startOfDay(to, 1));
      if (cursor) params.set("cursor", cursor);
      let page = await call<Page>(`/api/admin/logs?${params}`);
      // The server searches part of the files at a time. Go on until something is found.
      while (request === latest && page.items.length === 0 && page.nextCursor) {
        searchedTo = page.searchedTo;
        params.set("cursor", page.nextCursor);
        page = await call<Page>(`/api/admin/logs?${params}`);
      }
      if (request !== latest) return;
      items = cursor ? [...items, ...page.items] : page.items;
      nextCursor = page.nextCursor;
      searchedTo = page.searchedTo;
    } catch (reason) {
      if (request !== latest) return;
      error = messageOf(reason);
      if (!cursor) { items = []; nextCursor = null; }
    } finally {
      if (request === latest) loading = false;
    }
  }

  function show(next: Partial<typeof none>) {
    filters = { ...none, ...next };
    void load();
  }

  onMount(() => {
    const read = () => {
      const given = new URLSearchParams(location.hash.slice(1));
      filters = Object.fromEntries(Object.keys(none).map((name) => [name, given.get(name) ?? ""])) as typeof none;
      void load();
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  });
</script>

<div>
  <h1 class="ui-page-title">Logs</h1>
  <p class="mt-2 text-muted">What the web app and the video worker did, newest first. Select a line for its details.</p>
</div>

<form class="flex flex-wrap items-end gap-3" role="search" onsubmit={(event) => { event.preventDefault(); void load(); }}>
  <label class="grid min-w-0 gap-1 text-sm font-semibold">Tenant
    <input class="ui-field sm:w-52" type="search" placeholder="Name or ID" maxlength="100" bind:value={filters.tenant} />
  </label>
  <label class="grid min-w-0 gap-1 text-sm font-semibold">Person
    <input class="ui-field sm:w-52" type="search" placeholder="Name or email" maxlength="100" bind:value={filters.person} />
  </label>
  <label class="grid min-w-0 gap-1 text-sm font-semibold">Request or job
    <input class="ui-field sm:w-52" type="search" placeholder="Complete ID" maxlength="200" bind:value={filters.request} />
  </label>
  <label class="grid gap-1 text-sm font-semibold">Show
    <select class="ui-field" bind:value={filters.level} onchange={() => load()}>
      <option value="">Everything</option>
      <option value="warning">Warnings and errors</option>
      <option value="error">Errors</option>
    </select>
  </label>
  <label class="grid gap-1 text-sm font-semibold">Service
    <select class="ui-field" bind:value={filters.service} onchange={() => load()}>
      <option value="">All</option>
      {#each Object.entries(services) as [id, label] (id)}<option value={id}>{label}</option>{/each}
    </select>
  </label>
  <label class="grid gap-1 text-sm font-semibold">From
    <input class="ui-field" type="date" max={filters.to || undefined} bind:value={filters.from} />
  </label>
  <label class="grid gap-1 text-sm font-semibold">To
    <input class="ui-field" type="date" min={filters.from || undefined} bind:value={filters.to} />
  </label>
  <button class="ui-button" type="submit">Search</button>
  {#if Object.values(filters).some(Boolean)}<button class="ui-button" type="button" onclick={() => show({})}>Clear</button>{/if}
</form>

{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if items.length > 0}
  <ul class="ui-panel divide-y divide-line text-sm" aria-label="Log lines">
    {#each items as item, index (index)}
      <li>
        <details>
          <summary class="cursor-pointer px-4 py-3">
            {#if levels[item.level]}<span class="font-semibold text-accent">{levels[item.level]}</span>{" · "}{/if}<span class="font-semibold break-words">{item.message}</span>{item.status === null ? "" : ` · ${item.status}`}
            <span class="mt-1 flex flex-wrap justify-between gap-x-4 text-muted">
              <span class="min-w-0 break-words">{[services[item.service], item.person, item.organization ?? (item.organizationId ? "Deleted tenant" : null)].filter(Boolean).join(" · ")}</span>
              <time datetime={item.at}>{new Date(item.at).toLocaleString()}</time>
            </span>
          </summary>
          <div class="grid gap-3 border-t border-line bg-[var(--ui-surface-subtle)] px-4 py-3">
            {#if item.call}<p class="break-all">{item.call}</p>{/if}
            {#if item.ms !== null}<p>Took {item.ms.toLocaleString()} ms</p>{/if}
            {#if item.details.length > 0}
              <dl class="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
                {#each item.details as detail (detail.name)}
                  <dt class="font-semibold">{detail.name}</dt><dd class="break-words whitespace-pre-wrap">{detail.value}</dd>
                {/each}
              </dl>
            {/if}
            {#if item.requestId || item.jobId}<p class="break-all text-muted">{[item.requestId && `Request ${item.requestId}`, item.jobId && `Job ${item.jobId}`].filter(Boolean).join(" · ")}</p>{/if}
            <div class="flex flex-wrap gap-x-4 gap-y-2">
              {#if item.requestId && searched.request !== item.requestId}<button class="ui-link" type="button" onclick={() => show({ request: item.requestId ?? "" })}>All lines of this request</button>{/if}
              {#if item.jobId && searched.request !== item.jobId}<button class="ui-link" type="button" onclick={() => show({ request: item.jobId ?? "" })}>All lines of this job</button>{/if}
              {#if item.organizationId && item.organization}<a class="ui-link" href={`/app/admin/tenants/${item.organizationId}`}>Open {item.organization}</a>{/if}
            </div>
          </div>
        </details>
      </li>
    {/each}
  </ul>
{:else if !loading && !error && !nextCursor}
  <p class="text-muted">No kept lines match. The oldest are replaced as new ones arrive.</p>
{/if}

{#if loading}<p class="text-sm text-muted" role="status">Searching logs…{searchedTo ? ` Back to ${new Date(searchedTo).toLocaleString()}` : ""}</p>
{:else if nextCursor}
  <div class="flex flex-wrap items-center gap-3">
    <button class="ui-button" type="button" onclick={() => load(nextCursor)}>Show older</button>
    {#if searchedTo}<p class="text-sm text-muted" role="status">Searched back to {new Date(searchedTo).toLocaleString()}</p>{/if}
  </div>
{/if}
