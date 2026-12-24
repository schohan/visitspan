<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import People, { type Invite, type Member, type Team } from "../members/People.svelte";
  import ActivityList, { type Activity } from "./ActivityList.svelte";
  import { allRoles, call, day, messageOf, plans, roleLabel } from "@/lib/client";

  type Detail = {
    /** Set while you act with a role in this tenant. */
    assumedRole: string | null;
    organization: { id: string; name: string; slug: string; plan: string; status: string; createdAt: string };
    billing: { limits: { maxSeats: number; maxTeams: number }; seats: number; teams: number; managedByStripe: boolean };
    features: { key: string; label: string; description: string; value: boolean | null; standard: boolean }[];
    members: Member[];
    invites: Invite[];
    canEmail: boolean;
    teams: Team[];
    activity: Activity[];
  };

  let { id }: { id: string } = $props();
  let detail = $state<Detail | null>(null);
  let name = $state("");
  let plan = $state("");
  let busy = $state(false);
  let notice = $state("");
  let error = $state("");

  const active = $derived(detail?.organization.status === "active");
  const canManage = $derived(active && !detail?.assumedRole);
  const changed = $derived(detail !== null && (name.trim() !== detail.organization.name || plan !== detail.organization.plan));

  async function load() {
    detail = await call<Detail>(`/api/admin/orgs/${id}`);
    name = detail.organization.name;
    plan = detail.organization.plan;
    document.title = `${name} · Visitspan`;
  }

  /** Runs one change, then shows the tenant as it is now. */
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
    // Also after a failure, so the fields show what is stored.
    await load().catch((reason) => { error ||= messageOf(reason); });
    busy = false;
  }

  const patch = (body: unknown) => call(`/api/admin/orgs/${id}`, { method: "PATCH", body });

  function setStatus(status: string, warning: string) {
    if (warning && !confirm(warning)) return;
    void run(status === "active" ? "Tenant activated." : `Tenant ${status}.`, () => patch({ status }));
  }

  onMount(() => { load().catch((reason) => { error = messageOf(reason); }); });
</script>

<a class="ui-link justify-self-start text-sm" href="/app/admin/tenants">← Tenants</a>
{#if notice}<p class="text-sm" role="status">{notice}</p>{/if}
{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}

{#if detail}
  {@const org = detail.organization}
  <header class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0">
      <h1 class="ui-page-title break-words">{org.name}</h1>
      <p class="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted"><Badge label={org.status} alert={!active} /> {org.slug} · Created {day(org.createdAt)}</p>
    </div>
    <div class="flex flex-wrap gap-2">
      {#if active}
        <a class="ui-button" href={`/app?org=${org.id}`}>{detail.assumedRole ? "Open workspace" : "Assume role"}</a>
        <button class="ui-button" type="button" disabled={busy} onclick={() => setStatus("suspended", `Suspend ${org.name}? Its people and folder connections lose access until you activate it. Nothing is deleted.`)}>Suspend</button>
        <button class="ui-button" type="button" disabled={busy} onclick={() => setStatus("deactivated", `Deactivate ${org.name}? Use this when a customer leaves. Access stops and nothing is deleted.`)}>Deactivate</button>
      {:else}
        <button class="ui-button ui-button--primary" type="button" disabled={busy} onclick={() => setStatus("active", "")}>Activate</button>
      {/if}
    </div>
  </header>

  <form class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="tenant-details" onsubmit={(event) => { event.preventDefault(); void run("Changes saved.", () => patch({ name, plan })); }}>
    <h2 class="text-2xl" id="tenant-details">Details</h2>
    <div class="flex flex-wrap items-end gap-3">
      <label class="grid min-w-0 gap-1 text-sm font-semibold">Name
        <input class="ui-field sm:w-80" bind:value={name} maxlength="80" required />
      </label>
      <label class="grid gap-1 text-sm font-semibold">Plan
        <select class="ui-field" bind:value={plan} disabled={detail.billing.managedByStripe}>
          {#each plans as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
        </select>
      </label>
      <button class="ui-button" type="submit" disabled={busy || !changed}>Save changes</button>
    </div>
    <p class="text-sm text-muted">
      {detail.billing.seats} of {detail.billing.limits.maxSeats} seats · {detail.billing.teams} of {detail.billing.limits.maxTeams} teams.
      {detail.billing.managedByStripe ? "The plan follows this tenant’s Stripe subscription or checkout." : "Changing the plan changes these limits. It does not charge anyone."}
    </p>
  </form>

  <section class="ui-panel grid gap-4 p-5 sm:p-6" aria-labelledby="tenant-features">
    <h2 class="text-2xl" id="tenant-features">Features</h2>
    {#each detail.features as feature (feature.key)}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <label class="min-w-0 sm:max-w-xl" for={feature.key}><span class="font-semibold">{feature.label}</span>
          <span class="block text-sm text-muted">{feature.description}</span></label>
        <select class="ui-field" id={feature.key} disabled={busy} bind:value={feature.value}
          onchange={() => run(`${feature.label} changed.`, () => call(`/api/admin/orgs/${id}/features`, { method: "PUT", body: { key: feature.key, value: feature.value } }))}>
          <option value={null}>Default ({feature.standard ? "on" : "off"})</option>
          <option value={true}>On</option>
          <option value={false}>Off</option>
        </select>
      </div>
    {/each}
  </section>

  {#if !active}<p class="text-sm text-muted">Activate this tenant to change its people or invitations.</p>
  {:else if !canManage}<p class="text-sm text-muted">You are acting as {roleLabel(detail.assumedRole ?? "")} here. Exit that role to change people or invitations on this page.</p>{/if}
  <People organizationId={org.id} members={detail.members} invites={detail.invites} teams={detail.teams} offered={allRoles.map((item) => item.id)}
    startRole="org_admin" canManage canInvite canEmail={detail.canEmail} locked={!canManage} userLinks changed={load} />

  <section class="grid gap-3" aria-labelledby="tenant-activity">
    <h2 class="text-2xl" id="tenant-activity">Recent changes</h2>
    <ActivityList items={detail.activity} />
    <a class="ui-link justify-self-start text-sm" href={`/app/admin/audit#${new URLSearchParams({ tenant: org.slug })}`}>All changes in this tenant</a>
  </section>
{:else if !error}
  <p class="text-sm text-muted" role="status">Loading tenant…</p>
{/if}
