<script lang="ts">
  import { untrack } from "svelte";
  import { call, messageOf } from "@/lib/client";
  import type { describeRuns, DiagnosticJob, DiagnosticRecording } from "@/lib/features/video-processing/diagnostics";
  import Alert from "../ui/Alert.svelte";
  import Badge from "../ui/Badge.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Skeleton from "../ui/Skeleton.svelte";
  import { jobKinds, jobStages, jobStatuses, logLevels, logServices } from "./labels";
  import ProcessingPlayer from "./ProcessingPlayer.svelte";

  let { id }: { /** Of a recording or a job. Empty on the page that asks for one. */ id: string } = $props();

  type Job = DiagnosticJob & { canRetry: boolean };
  type Report = Omit<Awaited<ReturnType<typeof describeRuns>>, "recording" | "jobs"> & {
    recording: DiagnosticRecording & { organizationId: string; organization: string | null; name: string | null; camera: string | null };
    jobs: Job[]; footage: boolean; whyNotCount: string;
  };
  type Line = { at: string; service: string; level: string; message: string; call: string; status: number | null; details: { name: string; value: string }[] };

  let wanted = $state("");
  let report = $state.raw<Report | null>(null);
  let version = $state("");
  let other = $state("");
  let error = $state("");
  let notice = $state("");
  let actionError = $state("");
  let busy = $state("");
  let refresh = $state(0);
  let reason = $state("");
  let lines = $state.raw<Line[] | null>(null);
  let logError = $state("");

  const order = Object.keys(jobKinds);
  const recording = $derived(report?.recording);
  const versions = $derived([...new Set(report?.jobs.map((job) => job.version) ?? [])]);
  const shown = $derived(report?.version ?? "");
  const jobsOf = (name: string) => (report?.jobs ?? []).filter((job) => job.version === name)
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.segment - b.segment);
  const jobs = $derived(jobsOf(shown));
  /** The job that says how people were found. */
  const counter = $derived(jobs.find((job) => job.kind === "direction-count") ?? jobs.find((job) => job.kind === "video"));
  const working = $derived(report?.jobs.some((job) => job.status === "queued" || job.status === "running") ?? false);
  const retryable = $derived(jobs.find((job) => job.canRetry));
  /** A run is found in the logs by its jobs and the requests that queued them. */
  const logKey = $derived([...new Set(jobs.flatMap((job) => [job.id, job.requestId ?? ""]))].filter(Boolean).slice(0, 20).join(","));
  const logFrom = $derived(jobs.map((job) => job.createdAt ?? "").filter(Boolean).sort()[0] ?? "");
  /** New lines are likely when a state changes. */
  const logState = $derived(jobs.map((job) => job.status + (job.stage ?? "") + job.attempt).join());

  $effect(() => {
    void refresh;
    const chosen = version;
    if (!id) return;
    const controller = new AbortController();
    call<Report>(`/api/admin/processing/${encodeURIComponent(id)}${chosen ? `?${new URLSearchParams({ version: chosen })}` : ""}`, { signal: controller.signal }).then((body) => {
      error = "";
      report = body;
    }, (cause) => { if (!controller.signal.aborted) error = messageOf(cause); });
    return () => controller.abort();
  });

  $effect(() => {
    if (!working) return;
    const timer = setInterval(() => { refresh += 1; }, 2500);
    return () => clearInterval(timer);
  });

  $effect(() => {
    const key = logKey;
    void logState;
    if (!key) { lines = []; return; }
    const controller = new AbortController();
    const from = untrack(() => logFrom);
    // The request that queued a job begins just before the job exists.
    const since = from ? new Date(Date.parse(from) - 60_000).toISOString() : "";
    call<{ items: Line[] }>(`/api/admin/logs?${new URLSearchParams({ request: key, limit: "50", ...(since ? { from: since } : {}) })}`, { signal: controller.signal })
      .then((body) => { logError = ""; lines = body.items; }, (cause) => { if (!controller.signal.aborted) logError = messageOf(cause); });
    return () => controller.abort();
  });

  function find(event: SubmitEvent) {
    event.preventDefault();
    location.assign(`/app/admin/processing/${encodeURIComponent(wanted.trim())}`);
  }

  async function act(name: string, run: () => Promise<void>) {
    if (busy) return;
    busy = name;
    notice = actionError = "";
    try { await run(); } catch (cause) { actionError = messageOf(cause); } finally { busy = ""; }
  }

  const retry = (job: Job) => act("retry", async () => {
    await call(`/api/admin/jobs/${job.id}/retry`, { method: "POST" });
    notice = "The job is waiting for the video worker.";
    refresh += 1;
  });

  const countAgain = () => act("count", async () => {
    if (!confirm("Count this recording again? The tenant sees the newest count. This run stays here to compare.")) return;
    const queued = await call<{ version: string }>(`/api/admin/processing/${recording!.id}/count`, { method: "POST" });
    other = shown === queued.version ? "" : shown;
    version = queued.version;
    notice = "A new count is waiting for the video worker.";
    refresh += 1;
  });

  function openFootage(event: SubmitEvent) {
    event.preventDefault();
    void act("role", async () => {
      // The least that can see cameras.
      await call("/api/admin/role", { method: "POST", body: { organizationId: recording!.organizationId, role: "viewer", reason } });
      // A full load, so the banner follows the role.
      location.reload();
    });
  }

  const time = (value: string | null | undefined) => (value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }) : "Unknown");
  const number = (value: number | null | undefined, digits = 0) => (value == null ? "Unknown" : value.toLocaleString(undefined, { maximumFractionDigits: digits }));

  function length(seconds: number | null | undefined): string {
    if (seconds == null) return "Unknown";
    if (seconds < 0.1) return "under 0.1 s";
    if (seconds < 60) return `${number(seconds, 1)} s`;
    return seconds < 3600 ? `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s` : `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;
  }

  const startFrom = { given: "Entered with the upload", video: "Read from the video", modified: "The file’s last change. It can be wrong", name: "Read from the file name" };
  const stateLabels: Record<string, string> = { ...jobStatuses, waiting: "Not started" };
  const verdictLabels: Record<string, string> = { done: "Finished", running: "Running", waiting: "Waiting", failed: "Failed", deleted: "Deleted", none: "Not counted" };
  const checkLabels = { ok: "OK", problem: "Problem", note: "Note" };
  /** What the worker calls each decision, and whether it counted. */
  const decisions: Record<string, string> = {
    Entered: "Counted as an entry", Left: "Counted as an exit", "Too few observations": "Not counted: seen in too few samples",
    "Conflicting movement": "Not counted: moved both ways", "Still visible near clip end": "Not counted: still in view when the clip ended",
    "No sustained passage at the door": "Not counted: did not pass the door",
  };

  const input = $derived(recording ? [
    ["Codec", recording.codec ?? "Unknown"],
    ["Picture", recording.width && recording.height ? `${recording.width} × ${recording.height}${recording.rotation ? `, turned ${recording.rotation}°` : ""}` : "Unknown"],
    ["Frame rate", recording.frameRate ? `${number(recording.frameRate, 2)} per second` : "Unknown"],
    ["Length", length(recording.duration)],
    ["Size", recording.byteSize ? recording.byteSize < 1_000_000 ? `${number(recording.byteSize / 1000)} KB` : `${number(recording.byteSize / 1_000_000, 1)} MB` : "Unknown"],
    ["Starts", time(recording.sourceStart)],
    ["Start time from", recording.startFrom ? startFrom[recording.startFrom] : "Not recorded for older files"],
    ["Uploaded", time(recording.uploadedAt)],
    ["Playable copy", recording.normalized ? "Made by the worker" : "Not needed, or not made yet"],
  ] : []);
  /** The worker saves what it used with the result. */
  const unknown = $derived(counter?.status === "completed" ? "Unknown" : counter?.status === "failed" ? "Not saved: the run did not finish" : "Known when it finishes");
  const settings = $derived(counter ? [
    ["Detector", counter.model ?? unknown],
    ["Model version", counter.modelVersion ?? unknown],
    ["Sampling", `${counter.samplingFps} per second`],
    ["Tracker", counter.tracker === "iou" ? "IoU (overlap)" : counter.tracker ?? "Unknown"],
    ["Entry line", counter.boundary ? `Set, entry on the ${counter.boundary.entryDirection} side` : "Not used"],
    ["Version", counter.version],
  ] : []);

  /** One run in short, to set beside another. */
  function summary(name: string): [string, string][] {
    const own = jobsOf(name);
    const main = own.find((job) => job.kind === "direction-count") ?? own.find((job) => job.kind === "consolidate") ?? own[0];
    const watched = own.filter((job) => job.kind === "direction-count" || job.kind === "video");
    const sum = (key: "frameCount" | "trackCount") => (watched.some((job) => job.result) ? number(watched.reduce((total, job) => total + (job.result?.[key] ?? 0), 0)) : "—");
    const failed = own.find((job) => job.status === "failed");
    const unfinished = own.find((job) => job.status !== "completed");
    return [
      ["Result", failed ? "Failed" : stateLabels[unfinished?.status ?? "completed"] ?? ""],
      ["Queued", time(main?.createdAt)],
      ["Time taken", own.some((job) => job.seconds !== null) ? length(own.reduce((total, job) => total + (job.seconds ?? 0), 0)) : "—"],
      ["Entered", main?.result?.enteredCount?.toString() ?? "—"],
      ["Exited", main?.result?.leftCount?.toString() ?? "—"],
      ["Samples", sum("frameCount")],
      ["People followed", sum("trackCount")],
      ["Detector", [watched[0]?.model, watched[0]?.modelVersion].filter(Boolean).join(" ") || "—"],
      ["Sampling", watched[0] ? `${watched[0].samplingFps} per second` : "—"],
      ["Error", failed?.error ?? "—"],
    ];
  }
  const comparison = $derived(other && other !== shown ? summary(shown).map(([label, value], index) => ({ label, value, other: summary(other)[index]![1] })) : []);
</script>

{#snippet facts(items: string[][])}
  <dl class="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
    {#each items as [label, value] (label)}<dt class="text-muted">{label}</dt><dd class="break-words">{value}</dd>{/each}
  </dl>
{/snippet}

<PageHeader title="Video processing" note={id ? undefined : "Find out what happened to one recording."}>
  {#if id}<a class="ui-button" href="/app/admin/jobs">← Jobs</a>{/if}
</PageHeader>

{#if !id}
  <form class="flex flex-wrap items-end gap-3" onsubmit={find}>
    <label class="grid min-w-0 gap-1 text-sm font-semibold">Recording or job
      <input class="ui-field sm:w-72" placeholder="Complete ID" pattern="\s*[0-9a-fA-F]{'{24}'}\s*" title="An ID has 24 letters and numbers" bind:value={wanted} required />
    </label>
    <button class="ui-button ui-button--primary" type="submit">Open</button>
  </form>
  <p class="text-sm text-muted">Or select a job in <a class="ui-link" href="/app/admin/jobs#status=failed">failed jobs</a>.</p>
{:else if error && !report}
  <Alert>{error} <button class="ui-link" type="button" onclick={() => (refresh += 1)}>Try again</button></Alert>
{:else if !report || !recording}
  <Skeleton label="Loading the recording" rows={6} />
{:else}
  <div class="text-sm text-muted">
    {#if recording.name}<p class="font-semibold break-words text-ink">{[recording.name, recording.camera].filter(Boolean).join(" · ")}</p>{/if}
    <p>
      {#if recording.organization}<a class="ui-link" href={`/app/admin/tenants/${recording.organizationId}`}>{recording.organization}</a>{:else}Deleted tenant{/if}
      · <span class="break-all">Recording {recording.id}</span>
    </p>
  </div>
  {#if error}<Alert>{error}</Alert>{/if}

  <section class="ui-panel grid gap-3 p-4 sm:p-6" aria-labelledby="verdict-heading">
    <div class="flex flex-wrap items-center gap-3">
      <Badge label={verdictLabels[report.verdict.state] ?? report.verdict.state} alert={report.verdict.state === "failed"} />
      {#if report.verdict.stage}<span class="text-sm text-muted">{report.verdict.state === "failed" ? "Stopped at" : "Now at"}: {jobStages[report.verdict.stage] ?? jobKinds[report.verdict.stage] ?? report.verdict.stage}</span>{/if}
    </div>
    <h2 id="verdict-heading" class="text-2xl">{report.verdict.title}</h2>
    {#if report.verdict.advice}<p>{report.verdict.advice}</p>{/if}
    {#if report.verdict.error}<p class="rounded-lg bg-[var(--ui-surface-subtle)] px-3 py-2 text-sm break-words"><span class="text-muted">Message:</span> {report.verdict.error}</p>{/if}
    <div class="flex flex-wrap items-center gap-3">
      {#if retryable}<button class="ui-button" type="button" disabled={busy !== ""} onclick={() => retry(retryable)}>{busy === "retry" ? "Trying…" : "Try again"}</button>{/if}
      {#if !report.whyNotCount && !(retryable && counter?.kind === "direction-count")}<button class="ui-button" type="button" disabled={busy !== ""} onclick={countAgain}>{busy === "count" ? "Queueing…" : "Count again"}</button>{/if}
      {#if report.whyNotCount && recording.status === "ready"}<p class="text-sm text-muted">{report.whyNotCount}</p>{/if}
    </div>
    {#if notice && working}<p class="text-sm" role="status">{notice}</p>{/if}
    {#if actionError}<p class="text-sm text-accent" role="alert">{actionError}</p>{/if}
  </section>

  {#if versions.length > 1}
    <section class="grid gap-3" aria-labelledby="runs-heading">
      <h2 id="runs-heading" class="text-xl">Runs</h2>
      <div class="flex flex-wrap items-end gap-3">
        <label class="grid min-w-0 gap-1 text-sm font-semibold">Show
          <select class="ui-field max-w-full" value={shown} onchange={(event) => (version = event.currentTarget.value)}>
            {#each versions as item (item)}<option value={item}>{item}</option>{/each}
          </select>
        </label>
        <label class="grid min-w-0 gap-1 text-sm font-semibold">Compare with
          <select class="ui-field max-w-full" bind:value={other}>
            <option value="">Nothing</option>
            {#each versions.filter((item) => item !== shown) as item (item)}<option value={item}>{item}</option>{/each}
          </select>
        </label>
      </div>
      {#if comparison.length}
        <div class="ui-panel overflow-x-auto">
          <table class="w-full text-left text-sm" aria-label="Two runs side by side">
            <thead><tr class="border-b border-line"><th class="px-4 py-2"><span class="sr-only">Measure</span></th><th class="px-4 py-2 break-all">{shown}</th><th class="px-4 py-2 break-all">{other}</th></tr></thead>
            <tbody>
              {#each comparison as row (row.label)}
                <tr class="border-b border-line last:border-0">
                  <th class="px-4 py-2 font-normal text-muted">{row.label}</th>
                  <td class="px-4 py-2 break-words">{row.value}</td>
                  <td class={["px-4 py-2 break-words", row.value !== row.other && "font-semibold"]}>{row.other}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>
  {/if}

  <div class="grid items-start gap-5 lg:grid-cols-2">
    <div class="grid min-w-0 gap-5">
      <section class="ui-panel min-w-0 p-4 sm:p-5" aria-labelledby="stages-heading">
        <h2 id="stages-heading" class="text-xl">Stages</h2>
        {#each jobs as job (job.id)}
          <div class="mt-3 border-t border-line pt-3 text-sm first-of-type:border-0 first-of-type:pt-0">
            <p class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-semibold">{jobKinds[job.kind] ?? job.kind}{job.kind === "video" || job.kind === "extract" ? `, part ${job.segment + 1}` : ""}</span>
              <Badge label={jobStatuses[job.status] ?? job.status} alert={job.status === "failed"} />
            </p>
            <p class="text-muted">
              {[job.startedAt ? `Started ${time(job.startedAt)}` : `Queued ${time(job.createdAt)}`, job.seconds !== null && `took ${length(job.seconds)}`, job.attempt > 1 && `try ${job.attempt}`].filter(Boolean).join(" · ")}
            </p>
            {#if job.worker}<p class="break-all text-muted">Worker {job.worker}</p>{/if}
            {#if job.stages.length}
              <ol class="mt-2 divide-y divide-line" aria-label={`Stages of ${jobKinds[job.kind] ?? job.kind}`}>
                {#each job.stages as stage (stage.id)}
                  <li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5">
                    <span>{jobStages[stage.id]}</span>
                    <span class="flex items-center gap-2 text-muted tabular-nums">{stage.seconds === null ? "" : length(stage.seconds)}<Badge label={stateLabels[stage.state] ?? stage.state} alert={stage.state === "failed"} /></span>
                  </li>
                {/each}
              </ol>
            {/if}
            {#if job.error}<p class="mt-1 break-words text-accent">{job.error}</p>{/if}
          </div>
        {:else}
          <p class="mt-2 text-sm text-muted">No job has been queued.</p>
        {/each}
      </section>

      <section class="ui-panel min-w-0 p-4 sm:p-5" aria-labelledby="checks-heading">
        <h2 id="checks-heading" class="text-xl">Checks</h2>
        <ul class="mt-2 divide-y divide-line text-sm">
          {#each report.checks as check (check.id)}
            <li class="py-2">
              <p class="flex flex-wrap items-center justify-between gap-2"><span class="font-semibold">{check.label}</span><Badge label={checkLabels[check.state]} alert={check.state === "problem"} /></p>
              <p class="text-muted">{check.text}</p>
            </li>
          {:else}
            <li class="py-2 text-muted">{report.verdict.state === "failed" ? "The run stopped, so there is no count to check." : "Checks run when a count finishes."}</li>
          {/each}
        </ul>
      </section>

      <section class="ui-panel min-w-0 p-4 sm:p-5" aria-labelledby="tracks-heading">
        <h2 id="tracks-heading" class="text-xl">People followed</h2>
        <p class="mt-1 text-sm text-muted">Each is one anonymous track. One person can become two tracks.</p>
        <ul class="mt-2 divide-y divide-line text-sm">
          {#each report.decisions as item (item.decision)}
            <li class="flex justify-between gap-3 py-2"><span>{decisions[item.decision] ?? item.decision}</span><span class="font-semibold tabular-nums">{number(item.tracks)}</span></li>
          {:else}
            <li class="py-2 text-muted">{report.verdict.state === "done" ? "This run saved no decisions." : report.verdict.state === "failed" ? "The run stopped before it decided." : "Known when the last stage begins."}</li>
          {/each}
        </ul>
      </section>
    </div>

    <div class="grid min-w-0 gap-5">
      <section class="ui-panel min-w-0 p-4 sm:p-5" aria-labelledby="input-heading">
        <h2 id="input-heading" class="text-xl">Input</h2>
        {@render facts(input)}
      </section>
      {#if settings.length}
        <section class="ui-panel min-w-0 p-4 sm:p-5" aria-labelledby="settings-heading">
          <h2 id="settings-heading" class="text-xl">Settings</h2>
          {@render facts(settings)}
        </section>
      {/if}
    </div>
  </div>

  <section class="grid gap-3" aria-labelledby="footage-heading">
    <h2 id="footage-heading" class="text-xl">Footage</h2>
    {#if report.footage}
      <ProcessingPlayer {recording} {jobs} crossings={report.crossings} moreCrossings={report.moreCrossings} />
    {:else if recording.status !== "ready"}
      <p class="text-sm text-muted">There is no footage to play.</p>
    {:else if !recording.organization}
      <p class="text-sm text-muted">The tenant was deleted.</p>
    {:else}
      <form class="ui-panel grid justify-items-start gap-3 p-4 sm:p-5" onsubmit={openFootage}>
        <p class="max-w-2xl text-sm text-muted">The footage and its names belong to {recording.organization}. To open them, act as a Viewer there for up to an hour. The visit and your reason are recorded. A role you hold elsewhere ends.</p>
        <label class="grid w-full max-w-md gap-1 text-sm font-semibold">Reason
          <input class="ui-field" bind:value={reason} minlength="3" maxlength="200" placeholder="For example, a support ticket" required />
        </label>
        <button class="ui-button" type="submit" disabled={busy !== ""}>{busy === "role" ? "Opening…" : "Open footage"}</button>
      </form>
    {/if}
  </section>

  <section class="grid gap-3" aria-labelledby="logs-heading">
    <div class="flex flex-wrap items-baseline justify-between gap-3">
      <h2 id="logs-heading" class="text-xl">Logs</h2>
      {#if logKey}<a class="ui-link text-sm" href={`/app/admin/logs#${new URLSearchParams({ request: logKey })}`}>Open in Logs</a>{/if}
    </div>
    {#if logError}<p class="text-sm text-accent" role="alert">{logError}</p>{/if}
    {#if lines === null}<p class="text-sm text-muted" role="status">Searching logs…</p>
    {:else if lines.length}
      <ul class="ui-panel max-h-96 divide-y divide-line overflow-auto text-sm" aria-label="Log lines of this run">
        {#each lines as line, index (index)}
          <li class="px-4 py-2.5">
            <p class="break-words">{#if logLevels[line.level]}<span class="font-semibold text-accent">{logLevels[line.level]}</span>{" · "}{/if}<span class="font-semibold">{line.message}</span>{line.status === null ? "" : ` · ${line.status}`}</p>
            {#each line.details.filter((detail) => detail.name === "error" || detail.name === "trace" || detail.name === "frames") as detail (detail.name)}
              <p class="break-words whitespace-pre-wrap text-muted">{detail.name}: {detail.value}</p>
            {/each}
            <p class="text-muted">{logServices[line.service] ?? line.service} · <time datetime={line.at}>{time(line.at)}</time></p>
          </li>
        {/each}
      </ul>
    {:else if !logError}<p class="text-sm text-muted">No kept lines. The oldest are replaced as new ones arrive.</p>{/if}
  </section>
{/if}
