<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import CopyLink from "../ui/CopyLink.svelte";
  import { call, day, messageOf, plans, roleLabel, roles } from "@/lib/client";

  type Member = { id: string; name: string; email: string; role: string; team: string | null; status: string; suspended: boolean };
  type Detail = {
    /** Set while you act with a role in this tenant. */
    assumedRole: string | null;
    organization: { id: string; name: string; slug: string; plan: string; status: string; createdAt: string };
    billing: { limits: { maxSeats: number; maxTeams: number }; seats: number; teams: number; managedByStripe: boolean };
    members: Member[];
    invites: { id: string; email: string; role: string; expiresAt: string }[];
    activity: { at: string; action: string; by: string; assumedRole: string | null }[];
  };

  let { id }: { id: string } = $props();
  let detail = $state<Detail | null>(null);
  let name = $state("");
  let plan = $state("");
  let email = $state("");
  let role = $state("org_admin");
  let invitePath = $state("");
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
  const member = (item: Member, body: unknown) => call(`/api/orgs/${id}/memberships/${item.id}`, { method: "POST", body });

  function setStatus(status: string, warning: string) {
    if (warning && !confirm(warning)) return;
    void run(status === "active" ? "Tenant activated." : `Tenant ${status}.`, () => patch({ status }));
  }

  function invite(event: SubmitEvent) {
    event.preventDefault();
    invitePath = "";
    void run(`Invitation created for ${email}.`, async () => {
      const result = await call<{ invite: { acceptPath: string } }>(`/api/orgs/${id}/invites`, { method: "POST", body: { email, role } });
      invitePath = result.invite.acceptPath;
      email = "";
    });
  }

  function remove(item: Member) {
    if (!confirm(`Remove ${item.email} from this tenant? Their account stays, and they can be invited again.`)) return;
    void run(`${item.email} removed.`, () => member(item, { action: "delete" }));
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

  <section class="grid gap-3" aria-labelledby="tenant-members">
    <h2 class="text-2xl" id="tenant-members">Members</h2>
    {#if !active}<p class="text-sm text-muted">Activate this tenant to change its members or invitations.</p>
    {:else if !canManage}<p class="text-sm text-muted">You are acting as {roleLabel(detail.assumedRole ?? "")} here. Exit that role to change members or invitations on this page.</p>{/if}
    {#if detail.members.length === 0}
      <p class="text-muted">Nobody has joined yet.</p>
    {:else}
      <div class="ui-panel overflow-x-auto">
        <table class="w-full min-w-[42rem] text-left text-sm">
          <thead class="border-b border-line text-xs tracking-wide text-muted uppercase">
            <tr><th class="px-4 py-3">Person</th><th class="px-4 py-3">Role</th><th class="px-4 py-3">Status</th><th class="px-4 py-3">Actions</th></tr>
          </thead>
          <tbody class="divide-y divide-line">
            {#each detail.members as item (item.id)}
              <tr>
                <td class="px-4 py-3"><span class="font-semibold">{item.name}</span><span class="block text-muted">{item.email}</span></td>
                <td class="px-4 py-3">
                  {#if item.team !== null}
                    {roleLabel(item.role)} · {item.team}
                  {:else}
                    <select class="ui-field" aria-label={`Role for ${item.email}`} value={item.role} disabled={busy || !canManage || item.status !== "active"}
                      onchange={(event) => { const next = event.currentTarget.value; void run(`${item.email} is now ${roleLabel(next)}.`, () => member(item, { action: "role", role: next })); }}>
                      {#if !roles.some((entry) => entry.id === item.role)}<option value={item.role}>{roleLabel(item.role)}</option>{/if}
                      {#each roles as entry (entry.id)}<option value={entry.id}>{entry.label}</option>{/each}
                    </select>
                  {/if}
                </td>
                <td class="px-4 py-3"><Badge label={item.suspended ? "Account suspended" : item.status} alert={item.suspended || item.status !== "active"} /></td>
                <td class="px-4 py-3">
                  <div class="flex flex-wrap gap-x-4">
                    {#if item.status === "active"}
                      <button class="ui-link" type="button" disabled={busy || !canManage} onclick={() => run(`${item.email} deactivated.`, () => member(item, { action: "deactivate" }))}>Deactivate</button>
                    {:else}
                      <button class="ui-link" type="button" disabled={busy || !canManage} onclick={() => run(`${item.email} reactivated.`, () => member(item, { action: "reactivate" }))}>Reactivate</button>
                    {/if}
                    <button class="ui-link" type="button" disabled={busy || !canManage} onclick={() => remove(item)}>Remove</button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  <section class="grid gap-3" aria-labelledby="tenant-invites">
    <h2 class="text-2xl" id="tenant-invites">Invitations</h2>
    <form class="flex flex-wrap items-end gap-3" onsubmit={invite}>
      <label class="grid min-w-0 gap-1 text-sm font-semibold">Email
        <input class="ui-field sm:w-72" type="email" bind:value={email} disabled={!canManage} required />
      </label>
      <label class="grid gap-1 text-sm font-semibold">Role
        <select class="ui-field" bind:value={role} disabled={!canManage}>
          {#each roles as entry (entry.id)}<option value={entry.id}>{entry.label}</option>{/each}
        </select>
      </label>
      <button class="ui-button" type="submit" disabled={busy || !canManage}>Create invitation</button>
    </form>
    {#if invitePath}<CopyLink label="Invite link" hint="Copy this link now and send it to that person. It is shown once and works for 7 days." path={invitePath} />{/if}
    <ul class="grid gap-2">
      {#each detail.invites as item (item.id)}
        <li class="ui-panel flex flex-wrap items-center justify-between gap-x-4 px-4 py-2 text-sm">
          <span class="min-w-0 break-words">{item.email} · {roleLabel(item.role)} · Expires {day(item.expiresAt)}</span>
          <button class="ui-link" type="button" aria-label={`Revoke invitation for ${item.email}`} disabled={busy || !canManage}
            onclick={() => { invitePath = ""; void run("Invitation revoked. Its link no longer works.", () => call(`/api/orgs/${id}/invites/${item.id}`, { method: "DELETE" })); }}>Revoke</button>
        </li>
      {:else}
        <li class="text-sm text-muted">No pending invitations.</li>
      {/each}
    </ul>
  </section>

  <section class="grid gap-3" aria-labelledby="tenant-activity">
    <h2 class="text-2xl" id="tenant-activity">Recent changes</h2>
    <ul class="ui-panel divide-y divide-line text-sm">
      {#each detail.activity as item, index (index)}
        <li class="flex flex-wrap justify-between gap-x-4 px-4 py-2"><span>{item.action} · {item.by}{item.assumedRole ? ` as ${roleLabel(item.assumedRole)}` : ""}</span><time class="text-muted" datetime={item.at}>{new Date(item.at).toLocaleString()}</time></li>
      {:else}
        <li class="px-4 py-3 text-muted">Nothing recorded yet.</li>
      {/each}
    </ul>
  </section>
{:else if !error}
  <p class="text-sm text-muted" role="status">Loading tenant…</p>
{/if}
