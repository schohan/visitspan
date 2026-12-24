<script lang="ts" module>
  export type Member = {
    id: string; userId: string; name: string; email: string; role: string; team: string | null; status: string; suspended: boolean;
  };
  export type Invite = { id: string; email: string; role: string; team: string | null; expiresAt: string };
  export type Team = { id: string; name: string };
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import Badge from "../ui/Badge.svelte";
  import CopyLink from "../ui/CopyLink.svelte";
  import { allRoles, call, day, inviteHint, messageOf, roleLabel, roles } from "@/lib/client";

  let {
    organizationId, members, invites, teams, offered, startRole = "org_member", canManage, canInvite, canEmail, locked = false, self = "", userLinks = false, changed,
  }: {
    organizationId: string;
    members: Member[];
    invites: Invite[];
    teams: Team[];
    /** The roles this person may give in an invitation. */
    offered: readonly string[];
    startRole?: string;
    canManage: boolean;
    canInvite: boolean;
    /** Whether this server sends email. */
    canEmail: boolean;
    /** Shows everything, but allows no changes. */
    locked?: boolean;
    /** The signed-in person, when they are one of the members. */
    self?: string;
    /** Links each person to their platform page. */
    userLinks?: boolean;
    /** Loads the lists again. */
    changed: () => Promise<unknown>;
  } = $props();

  const teamRoles = ["team_admin", "team_member"];

  let email = $state("");
  let chosenRole = $state(untrack(() => startRole));
  let team = $state("");
  let link = $state<{ email: string; path: string; hint: string } | null>(null);
  let busy = $state(false);
  let notice = $state("");
  let error = $state("");

  // A team role only makes sense when there is a team to give it in.
  const choices = $derived(allRoles.filter((item) => offered.includes(item.id) && (teams.length > 0 || !teamRoles.includes(item.id))));
  const role = $derived(choices.find((item) => item.id === chosenRole)?.id ?? choices[0]?.id ?? "");
  const teamId = $derived(teams.find((item) => item.id === team)?.id ?? teams[0]?.id ?? "");
  const off = $derived(busy || locked);

  const rolesFor = (item: Member) => item.team === null ? roles : allRoles.filter((entry) => teamRoles.includes(entry.id));
  const base = $derived(`/api/orgs/${organizationId}`);
  const member = (item: Member, body: unknown) => call(`${base}/memberships/${item.id}`, { method: "POST", body });

  async function run(done: string, change: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    notice = error = "";
    link = null;
    try {
      await change();
      notice = done;
    } catch (reason) {
      error = messageOf(reason);
    }
    // Also after a failure, so the page shows what is stored.
    await changed().catch((reason) => { error ||= messageOf(reason); });
    busy = false;
  }

  function invite(event: SubmitEvent) {
    event.preventDefault();
    void run(`Invitation created for ${email}.`, async () => {
      const body = { email, role, ...(teamRoles.includes(role) ? { teamId } : {}) };
      const result = await call<{ invite: { email: string; acceptPath: string; emailed: string } }>(`${base}/invites`, { method: "POST", body });
      link = { email: result.invite.email, path: result.invite.acceptPath, hint: inviteHint(result.invite.emailed, "that person") };
      email = "";
    });
  }

  function replaceLink(item: Invite) {
    if (!confirm(`Make a new link for ${item.email}? The old link stops working.`)) return;
    void run(`New link made for ${item.email}. The old one no longer works.`, async () => {
      const result = await call<{ invite: { acceptPath: string } }>(`${base}/invites/${item.id}`, { method: "POST" });
      link = { email: item.email, path: result.invite.acceptPath, hint: inviteHint("off", "that person") };
    });
  }

  function changeRole(item: Member, select: HTMLSelectElement) {
    const next = select.value;
    if (item.userId === self && !confirm("Change your own role? You may no longer be able to open this page.")) {
      select.value = item.role;
      return;
    }
    void run(`${item.email} is now ${roleLabel(next)}.`, () => member(item, { action: "role", role: next }));
  }

  function end(item: Member, action: "deactivate" | "delete") {
    const place = item.team === null ? "this organization" : `the ${item.team} team`;
    const question = action === "delete"
      ? `Remove ${item.email} from ${place}? Their account stays, and they can be invited again.`
      : `Deactivate ${item.email}? They lose access to ${place} until you reactivate them.`;
    if (!confirm(item.userId === self ? `This is you. ${question}` : question)) return;
    void run(action === "delete" ? `${item.email} removed.` : `${item.email} deactivated.`, () => member(item, { action }));
  }
</script>

{#if notice}<p class="text-sm" role="status">{notice}</p>{/if}
{#if error}<p class="text-sm text-accent" role="alert">{error}</p>{/if}
{#if link}<CopyLink label={`Invite link for ${link.email}`} hint={link.hint} path={link.path} />{/if}

{#if canManage}
  <section class="grid gap-3" aria-labelledby="people-heading">
    <h2 class="text-2xl" id="people-heading">People</h2>
    {#if members.length === 0}
      <p class="text-muted">Nobody has joined yet.</p>
    {:else}
      <div class="ui-panel overflow-x-auto">
        <table class="w-full min-w-[42rem] text-left text-sm">
          <thead class="border-b border-line text-xs tracking-wide text-muted uppercase">
            <tr><th class="px-4 py-3">Person</th><th class="px-4 py-3">Role</th><th class="px-4 py-3">Status</th><th class="px-4 py-3">Actions</th></tr>
          </thead>
          <tbody class="divide-y divide-line">
            {#each members as item (item.id)}
              <tr>
                <td class="px-4 py-3">
                  {#if userLinks}<a class="ui-link" href={`/app/admin/users/${item.userId}`}>{item.name}</a>{:else}<span class="font-semibold">{item.name}{item.userId === self ? " (you)" : ""}</span>{/if}
                  <span class="block text-muted">{item.email}</span>
                </td>
                <td class="px-4 py-3">
                  <select class="ui-field" aria-label={`Role for ${item.email}${item.team === null ? "" : ` in ${item.team}`}`} value={item.role} disabled={off || item.status !== "active"}
                    onchange={(event) => changeRole(item, event.currentTarget)}>
                    {#if !rolesFor(item).some((entry) => entry.id === item.role)}<option value={item.role}>{roleLabel(item.role)}</option>{/if}
                    {#each rolesFor(item) as entry (entry.id)}<option value={entry.id}>{entry.label}</option>{/each}
                  </select>
                  {#if item.team !== null}<span class="mt-1 block text-muted">{item.team} team</span>{/if}
                </td>
                <td class="px-4 py-3"><Badge label={item.suspended ? "Account suspended" : item.status} alert={item.suspended || item.status !== "active"} /></td>
                <td class="px-4 py-3">
                  <div class="flex flex-wrap gap-x-4">
                    {#if item.status === "active"}
                      <button class="ui-link" type="button" disabled={off} onclick={() => end(item, "deactivate")}>Deactivate</button>
                    {:else}
                      <button class="ui-link" type="button" disabled={off} onclick={() => run(`${item.email} reactivated.`, () => member(item, { action: "reactivate" }))}>Reactivate</button>
                    {/if}
                    <button class="ui-link" type="button" disabled={off} onclick={() => end(item, "delete")}>Remove</button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
{/if}

{#if canInvite}
  <section class="grid gap-3" aria-labelledby="invitations-heading">
    <h2 class="text-2xl" id="invitations-heading">Invitations</h2>
    <form class="flex flex-wrap items-end gap-3" onsubmit={invite}>
      <label class="grid min-w-0 gap-1 text-sm font-semibold">Email
        <input class="ui-field sm:w-72" type="email" bind:value={email} disabled={locked} required />
      </label>
      <label class="grid gap-1 text-sm font-semibold">Role
        <select class="ui-field" bind:value={() => role, (next) => (chosenRole = next)} disabled={locked}>
          {#each choices as entry (entry.id)}<option value={entry.id}>{entry.label}</option>{/each}
        </select>
      </label>
      {#if teamRoles.includes(role)}
        <label class="grid gap-1 text-sm font-semibold">Team
          <select class="ui-field" bind:value={() => teamId, (next) => (team = next)} disabled={locked}>
            {#each teams as entry (entry.id)}<option value={entry.id}>{entry.name}</option>{/each}
          </select>
        </label>
      {/if}
      <button class="ui-button" type="submit" disabled={off || !role}>Create invitation</button>
    </form>
    <ul class="grid gap-2">
      {#each invites as item (item.id)}
        <li class="ui-panel flex flex-wrap items-center justify-between gap-x-4 px-4 py-2 text-sm">
          <span class="min-w-0 break-words">{item.email} · {roleLabel(item.role)}{item.team === null ? "" : `, ${item.team}`} · Expires {day(item.expiresAt)}</span>
          {#if canManage}
            <span class="flex flex-wrap gap-x-4">
              {#if canEmail}
                <button class="ui-link" type="button" aria-label={`Resend email to ${item.email}`} disabled={off}
                  onclick={() => run(`Invitation emailed to ${item.email}. It works for 7 more days.`, () => call(`${base}/invites/${item.id}/email`, { method: "POST" }))}>Resend email</button>
              {/if}
              <button class="ui-link" type="button" aria-label={`Replace link for ${item.email}`} disabled={off} onclick={() => replaceLink(item)}>Replace link</button>
              <button class="ui-link" type="button" aria-label={`Revoke invitation for ${item.email}`} disabled={off}
                onclick={() => run("Invitation revoked. Its link no longer works.", () => call(`${base}/invites/${item.id}`, { method: "DELETE" }))}>Revoke</button>
            </span>
          {/if}
        </li>
      {:else}
        <li class="text-sm text-muted">No pending invitations.</li>
      {/each}
    </ul>
  </section>
{/if}
