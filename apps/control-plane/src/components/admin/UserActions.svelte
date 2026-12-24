<script lang="ts">
  import { call } from "@/lib/client";

  type User = { id: string; email: string; suspendedAt: string | null; superadmin: boolean };

  let { user, canEmail, busy, run }: {
    user: User;
    canEmail: boolean;
    busy: boolean;
    /** Makes the change, then shows `done` and the account as it is now. */
    run: (done: string, change: () => Promise<{ user: { suspendedAt: string | null; superadmin: boolean } }>) => void;
  } = $props();

  function act(action: string, done: string, warning: string) {
    if (warning && !confirm(warning)) return;
    run(done, () => call(`/api/admin/users/${user.id}`, { method: "POST", body: { action } }));
  }
</script>

<div class="flex flex-wrap gap-x-4">
  {#if user.suspendedAt}
    <button class="ui-link" type="button" disabled={busy} onclick={() => act("reactivate", `${user.email} can sign in again.`, "")}>Reactivate</button>
  {:else}
    {#if !user.superadmin}
      <button class="ui-link" type="button" disabled={busy} onclick={() => act("suspend", `${user.email} is suspended and signed out.`,
        `Suspend ${user.email}? They are signed out now and cannot sign in. API keys and folder connections they created stop working too.`)}>Suspend</button>
    {/if}
    <button class="ui-link" type="button" disabled={busy} onclick={() => act("sign_out", `${user.email} is signed out on every device.`, `Sign ${user.email} out on every device?`)}>Sign out</button>
    {#if canEmail}
      <button class="ui-link" type="button" disabled={busy} onclick={() => act("reset_password", `Reset link requested for ${user.email}.`, `Email a password reset link to ${user.email}?`)}>Reset password</button>
    {/if}
    {#if user.superadmin}
      <button class="ui-link" type="button" disabled={busy} onclick={() => act("remove_superadmin", `${user.email} is no longer a superadmin.`,
        `Remove superadmin from ${user.email}? They lose the Platform pages now. Their account and any organization role stay.`)}>Remove superadmin</button>
    {:else}
      <button class="ui-link" type="button" disabled={busy} onclick={() => act("add_superadmin", `${user.email} is now a superadmin.`,
        `Make ${user.email} a superadmin? They can then manage every tenant and user, including you.`)}>Make superadmin</button>
    {/if}
  {/if}
</div>
