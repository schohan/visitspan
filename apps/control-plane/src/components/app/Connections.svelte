<script lang="ts">
  import { launcherUrl } from "./launcher";
  import { onMount } from "svelte";

  type Connection = {
    _id: string; cameraId: string; lastSeen?: string; lastUpload?: string; lastLateArrival?: string;
    canEmail: boolean; emailAlert?: boolean; overdue: boolean; alertMinutes?: number; pending?: number; failed?: number; folderError?: boolean;
  };
  let { organizationId, cameras, locations, visible, onopen, onsetup, onrecordings }: {
    organizationId: string;
    cameras: { id: string; name: string; locationId: string; status: string }[];
    locations: { id: string; name: string }[];
    visible: boolean;
    onopen: () => void;
    onsetup: () => void;
    onrecordings: () => void;
  } = $props();

  const path = $derived(`/api/orgs/${organizationId}/connections`);
  const active = $derived(cameras.filter(camera => camera.status === "active"));
  let rows = $state<Connection[]>([]);
  let cameraId = $state("");
  let token = $state("");
  let busy = $state(false);
  let error = $state("");
  let loaded = $state(false);
  let now = $state(Date.now());

  let desktop = $state(false);
  let notificationError = $state("");
  let previous = new Set<string>();
  const alerts = $derived(rows.filter(row => row.overdue || row.folderError || row.failed));
  const intervals = [[0, "Off"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [360, "6 hours"], [720, "12 hours"], [1440, "24 hours"], [2880, "48 hours"]] as const;

  $effect(() => {
    if (!visible) token = "";
  });

  async function toggleDesktop() {
    notificationError = "";
    try {
      const enabling = !desktop;
      desktop = enabling && "Notification" in window && await Notification.requestPermission() === "granted";
      if (enabling && !desktop) {
        notificationError = "Desktop notifications unavailable. Workspace alerts remain active.";
      }
      if (desktop) sessionStorage.setItem("visitspan-alerts-" + organizationId, "yes");
      else sessionStorage.removeItem("visitspan-alerts-" + organizationId);
      previous.clear();
      notify();
    } catch {
      notificationError = "Desktop notifications unavailable. Workspace alerts remain active.";
    }
  }

  function notify() {
    if (!desktop) return;
    const current = new Set(alerts.map(row => row._id));
    if ([...current].some(id => !previous.has(id))) {
      try {
        new Notification("Visitspan · Check recording uploads", {
          body: "Open Connections for details.", tag: "visitspan-" + organizationId
        });
      } catch {
        notificationError = "Desktop notifications unavailable. Workspace alerts remain active.";
      }
    }
    previous = current;
  }

  function label(id: string) {
    const camera = cameras.find(c => c.id === id);
    const property = locations.find(l => l.id === camera?.locationId);
    return camera ? [property?.name, camera.name].filter(Boolean).join(" · ") : "Camera unavailable";
  }

  async function update(method = "GET", id = "", alertMinutes?: number, emailAlert?: boolean) {
    if (busy) return;
    busy = true;
    error = "";
    try {
      if (method !== "GET") {
        const result = await fetch(path, { method, headers: { "content-type": "application/json" },
          body: JSON.stringify(method === "POST" ? { cameraId } : { id, alertMinutes, emailAlert }) });
        if (!result.ok) {
          if ((await result.json()).code === "VERIFY_EMAIL") {
            error = "Sign out and sign in again to verify your email before enabling alerts.";
            return;
          }
          throw new Error();
        }
        if (method === "POST") token = (await result.json()).token;
        if (method === "DELETE" && token.startsWith(id + ".")) token = "";
      }
      const response = await fetch(path, { cache: "no-store" });
      if (!response.ok) throw new Error();
      rows = (await response.json()).items;
      now = Date.now();
      loaded = true;
      notify();
    } catch {
      error = "Couldn’t confirm connection status. Refresh before making another change.";
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    try { desktop = sessionStorage.getItem("visitspan-alerts-" + organizationId) === "yes"; } catch { /* In-app only. */ }
    void update();
    const timer = setInterval(() => void update(), 30000);
    return () => clearInterval(timer);
  });
</script>

{#if !visible}
  {#if error}
    <p role="status">Upload monitoring unavailable. <button class="ui-link" onclick={onopen}>Check connections</button></p>
  {:else if alerts.length}
    <aside role="status" class="ui-panel flex flex-wrap items-center justify-between gap-3 p-4">
      <p><strong>Recording delivery needs attention</strong> · {alerts.map(row => label(row.cameraId)).join(", ")}</p>
      <button class="ui-link" onclick={onopen}>Check connections →</button>
    </aside>
  {/if}
{:else}
<header class="flex flex-wrap items-center justify-between gap-3">
  <div>
    <h1 class="ui-page-title">Connections</h1>
    <p class="mt-1 text-muted">Automatically send completed recordings from a hotel computer.</p>
  </div>
  <button class="ui-button" disabled={busy} onclick={() => update()}>Refresh</button>
</header>

<section class="ui-panel grid gap-4 p-5 sm:p-6">
  <h2 class="text-2xl">Connect an export folder</h2>
  {#if token}
    <p>Save this private token for {label(cameraId)} now. It won’t be shown again.</p>
    <input class="ui-field w-full font-mono" readonly value={token} aria-label="Private folder token" onfocus={e => e.currentTarget.select()} />
    <p>On Windows, download both files into the same folder. Double-click the launcher, paste your token and choose the export folder. Keep the window open. Requires Node.js 22+.</p>
    <a class="ui-link w-fit" download="Start-Visitspan.cmd" href={launcherUrl(window.location.origin + path + "/sync")}>Download Windows launcher</a>
    <details>
      <summary class="cursor-pointer font-semibold">Other systems and command line</summary>
    <p>Set <code>VISITSPAN_TOKEN</code> on the export computer. Download the client and replace the example folder below with your camera’s dedicated folder.</p>
    <code class="rounded-lg bg-ink p-4 text-sm break-all text-paper">node visitspan-sync.mjs "{window.location.origin}{path}/sync" "/path/to/exports"</code>
    </details>
    <div class="flex flex-wrap items-center gap-4">
      <a class="ui-button ui-button--primary" href="/visitspan-sync.mjs" download>Download sync client</a>
      <a class="ui-link" href="/help#sync" target="_blank" rel="noopener">Installation guide ↗</a>
      <button class="ui-button" onclick={() => token = ""}>Hide token</button>
    </div>
  {:else if active.length}
    <p class="text-muted">Use one folder per camera. Requires Node.js 22+ and MP4 or MOV exports up to 64 MiB. <a class="ui-link" href="/help#sync" target="_blank" rel="noopener">Setup instructions ↗</a></p>
    <div class="flex flex-wrap gap-3">
      <select class="ui-field min-w-0 flex-1" aria-label="Destination camera" bind:value={cameraId}>
        <option value="">Choose a camera</option>
        {#each active as camera}
          <option value={camera.id}>{label(camera.id)}</option>
        {/each}
      </select>
      <button class="ui-button ui-button--primary" disabled={busy || !cameraId} onclick={() => update("POST")}>Create connection</button>
    </div>
  {:else}
    <button class="ui-button w-fit" onclick={onsetup}>Set up an active camera</button>
  {/if}
</section>
{#if error}<p role="alert">{error}</p>{/if}
<div class="flex flex-wrap items-center justify-between gap-2">
  <h2 class="text-2xl">Folder activity</h2>
  <button class="ui-button" onclick={toggleDesktop}>{desktop ? "Disable desktop alerts" : "Enable desktop alerts"}</button>
  <button class="ui-link" onclick={onrecordings}>View recordings →</button>
</div>
<p class="text-sm text-muted">Alerts run while this workspace is open. Set a delay longer than your export interval. The timer starts at connection creation and resets on each new recording.</p>
{#if notificationError}<p role="status">{notificationError}</p>{/if}
{#each rows as row (row._id)}
  {@const status = !active.some(c => c.id === row.cameraId) ? "Camera unavailable" : !row.lastSeen ? "Waiting for first check-in" : now - Date.parse(row.lastSeen) > 300000 ? "Offline" : row.folderError ? "Folder unavailable" : row.failed ? "Needs attention" : "Connected"}
  <article class="ui-panel grid gap-4 p-5 sm:p-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h3 class="font-semibold">{label(row.cameraId)} · {row._id.slice(-6)}</h3>
      <span class="text-sm font-semibold text-accent">{status}</span>
    </div>
    {#if row.overdue}<p role="alert" class="font-semibold text-accent">Recording overdue. Check the export schedule and sync client.</p>{/if}
    {#if row.lastLateArrival}<p class="text-sm text-muted">Last delayed delivery recovered {new Date(row.lastLateArrival).toLocaleString()}.</p>{/if}
    <dl class="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <div><dt class="text-muted">Last check-in</dt><dd>{row.lastSeen ? new Date(row.lastSeen).toLocaleString() : "Never"}</dd></div>
      <div><dt class="text-muted">Last upload</dt><dd>{row.lastUpload ? new Date(row.lastUpload).toLocaleString() : "None yet"}</dd></div>
      <div><dt class="text-muted">Pending</dt><dd>{row.pending ?? "—"}</dd></div>
      <div><dt class="text-muted">Failed</dt><dd>{row.failed ?? "—"}</dd></div>
    </dl>
    <label class="flex flex-wrap items-center gap-3 text-sm">Alert after no new uploads for
      <select class="ui-field" disabled={busy} value={row.alertMinutes ?? 0}
        onchange={e => update("PATCH", row._id, Number(e.currentTarget.value))}>
        {#each intervals as interval}<option value={interval[0]}>{interval[1]}</option>{/each}
      </select>
    </label>
    {#if row.canEmail && (row.alertMinutes || row.emailAlert)}
      <button class="ui-button w-fit" disabled={busy} aria-pressed={!!row.emailAlert}
        onclick={() => update("PATCH", row._id, undefined, !row.emailAlert)}>
        {row.emailAlert ? "Disable overdue emails" : "Email me when uploads are overdue"}
      </button>
      {#if row.emailAlert}<p class="text-sm text-muted">{row.alertMinutes ? "We check every 15 minutes, even with the browser closed. One email per gap." : "Emails paused while the alert interval is off."}</p>{/if}
    {/if}
    <div class="flex justify-between gap-3 border-t border-line pt-3 text-sm">
      <a class="ui-link" href="/help#sync" target="_blank" rel="noopener">Setup and troubleshooting ↗</a>
      <button class="ui-link" disabled={busy} onclick={() => {
        if (confirm("Stop future uploads from this connection? Existing recordings will stay available.")) void update("DELETE", row._id);
      }}>Disconnect</button>
    </div>
  </article>
{:else}
  {#if !error}<p class="text-muted">{loaded ? "No folders connected yet." : "Checking connections…"}</p>{/if}
{/each}

{/if}
