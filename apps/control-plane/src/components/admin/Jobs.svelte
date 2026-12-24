<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import { call, messageOf } from "@/lib/client";

  type Job = {
    id: string; kind: string; status: string; organizationId: string; organization: string | null;
    createdAt: string; startedAt: string | null; completedAt: string | null; starts: number;
    error: string | null; canRetry: boolean; note: string;
  };
  type Page = { items: Job[]; nextCursor: string | null };

  const none = { tenant: "", status: "" };
  const statuses: Record<string, string> = { queued: "Waiting", running: "Running", completed: "Finished", failed: "Failed", blocked: "Waiting for an earlier step" };
  const kinds: Record<string, string> = {
    "direction-count": "Count entries and exits", normalize: "Prepare the video", extract: "Take out frames", video: "Find people",
    consolidate: "Join the parts", correlate: "Match visits", review: "Look for doubts", enroll: "Enroll a person",
  };

  let filters = $state({ ...none });
  /** The filters behind the list on screen, so Show older continues the same search. */
  let searched = $state({ ...none });
  let items = $state<Job[]>([]);
  let nextCursor = $state<string | null>(null);
  let loading = $state(true);
  let retrying = $state("");
  let notice = $state("");
  let error = $state("");
  let latest = 0;

  async function load(cursor: string | null = null) {
    const request = ++latest;
    loading = true;
    notice = error = "";
    if (!cursor) {
      searched = { ...filters };
      // After the #, so a tenant's name stays out of the logs.
      const kept = new URLSearchParams(Object.entries(searched).filter(([, value]) => value)).toString();
      history.replaceState(history.state, "", kept ? `#${kept}` : location.pathname);
    }
    try {
      const page = await call<Page>(`/api/admin/jobs?${new URLSearchParams({ limit: "50", ...searched, ...(cursor ? { cursor } : {}) })}`);
      if (request !== latest) return;
      items = cursor ? [...items, ...page.items] : page.items;
      nextCursor = page.nextCursor;
    } catch (reason) {
      if (request !== latest) return;
      error = messageOf(reason);
      if (!cursor) { items = []; nextCursor = null; }
    } finally {
      if (request === latest) loading = false;
    }
  }

  async function retry(id: string) {
    if (retrying) return;
    retrying = id;
    notice = error = "";
    try {
      const { job } = await call<{ job: Job }>(`/api/admin/jobs/${id}/retry`, { method: "POST" });
      items = items.map((item) => item.id === id ? job : item);
      notice = "The job is waiting for the video worker. Select Search to see how it goes.";
    } catch (reason) {
      error = messageOf(reason);
    } finally {
      retrying = "";
    }
  }

  function clear() {
    filters = { ...none };
    void load();
  }

  const time = (value: string) => new Date(value).toLocaleString();

  onMount(() => {
    const read = () => {
      const given = new URLSearchParams(location.hash.slice(1));
      filters = { tenant: given.get("tenant") ?? "", status: given.get("status") ?? "" };
      void load();
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  });
</script>

<div>
  <h1 class="ui-page-title">Jobs</h1>
  <p class="mt-2 text-muted">The video work of every tenant, newest first. Select a job for its details.</p>
</div>

<form class="flex flex-wrap items-end gap-3" role="search" onsubmit={(event) => { event.preventDefault(); void load(); }}>
  <label class="grid min-w-0 gap-1 text-sm font-semibold">Tenant
    <input class="ui-field sm:w-52" type="search" placeholder="Name or ID" maxlength="100" bind:value={filters.tenant} />
  </label>
  <label class="grid gap-1 text-sm font-semibold">Show
    <select class="ui-field" bind:value={filters.status} onchange={() => load()}>
      <option value="">Everything</option>
      {#each Object.entries(statuses) as [id, label] (id)}<option value={id}>{label}</option>{/each}
    </select>
  </label>
  <button class="ui-button" type="submit">Search</button>
  {#if filters.tenant || filters.status}<button class="ui-button" type="button" onclick={clear}>Clear</button>{/if}
</form>

{#if notice}<p class="text-sm" role="status">{notice}</p>{/if}
{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if items.length > 0}
  <ul class="ui-panel divide-y divide-line text-sm" aria-label="Video jobs">
    {#each items as item (item.id)}
      <li>
        <details>
          <summary class="cursor-pointer px-4 py-3">
            <span class="mr-2 font-semibold">{kinds[item.kind] ?? item.kind}</span><Badge label={statuses[item.status] ?? item.status} alert={item.status === "failed"} />
            <span class="mt-1 flex flex-wrap justify-between gap-x-4 text-muted">
              <span class="min-w-0 break-words">{item.organization ?? "Deleted tenant"}</span>
              <time datetime={item.createdAt}>{time(item.createdAt)}</time>
            </span>
          </summary>
          <div class="grid gap-3 border-t border-line bg-[var(--ui-surface-subtle)] px-4 py-3">
            {#if item.error}<p class="break-words">{item.error}</p>{/if}
            {#if item.note}<p>{item.note}</p>{/if}
            <p class="text-muted">
              {[item.startedAt ? `Started ${time(item.startedAt)}` : "Not started", item.completedAt && `${item.status === "failed" ? "Failed" : "Finished"} ${time(item.completedAt)}`,
                item.starts > 1 && `Started ${item.starts} times`].filter(Boolean).join(" · ")}
            </p>
            <p class="break-all text-muted">Job {item.id}</p>
            <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
              {#if item.canRetry}<button class="ui-button" type="button" disabled={retrying !== ""} onclick={() => retry(item.id)}>{retrying === item.id ? "Trying…" : "Try again"}</button>{/if}
              <a class="ui-link" href={`/app/admin/logs#${new URLSearchParams({ request: item.id })}`}>Logs of this job</a>
              {#if item.organization}<a class="ui-link" href={`/app/admin/tenants/${item.organizationId}`}>Open {item.organization}</a>{/if}
            </div>
          </div>
        </details>
      </li>
    {/each}
  </ul>
{:else if !loading && !error}
  <p class="text-muted">No jobs match.</p>
{/if}

{#if loading}<p class="text-sm text-muted" role="status">Loading jobs…</p>
{:else if nextCursor}<button class="ui-button justify-self-start" type="button" onclick={() => load(nextCursor)}>Show older</button>{/if}
