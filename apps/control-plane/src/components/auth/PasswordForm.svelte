<script lang="ts">
  import { createAuthClient } from "better-auth/client";
  const auth = createAuthClient();
  let { mode, invalid = false }: { mode: "change" | "request" | "reset"; invalid?: boolean } = $props();
  let email = $state("");
  let currentPassword = $state("");
  let newPassword = $state("");
  let confirm = $state("");
  let busy = $state(false);
  let message = $state("");
  let error = $state(invalid ? "That link expired. Request another one." : "");

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    message = error = "";
    if (mode !== "request" && newPassword !== confirm) {
      error = "Passwords do not match.";
      return;
    }
    busy = true;
    try {
      const result = mode === "request"
        ? await auth.requestPasswordReset({ email, redirectTo: new URL("/recover", location.origin).href })
        : mode === "reset"
          ? await auth.resetPassword({ newPassword, token: new URLSearchParams(location.search).get("token") ?? "" })
          : await auth.changePassword({ currentPassword, newPassword, revokeOtherSessions: true });
      if (result.error) {
        error = mode === "reset" ? "Unable to reset your password. Request a new link." : "Couldn’t complete your request. Check your details and try again.";
        return;
      }
      currentPassword = newPassword = confirm = "";
      message = mode === "request" ? "If your account exists, check your email for a reset link." : "Your password has been updated.";
      if (mode === "reset") history.replaceState(null, "", "/recover");
    } catch {
      error = "Cannot reach Visitspan. Try again.";
    } finally {
      busy = false;
    }
  }

  async function signOut() {
    busy = true;
    try {
      const result = await auth.signOut();
      if (result.error) throw new Error();
      location.assign("/login");
    } catch {
      error = "Couldn’t sign out. Try again.";
    } finally {
      busy = false;
    }
  }
</script>

<form class="mx-auto grid max-w-md gap-4 px-6 py-10" onsubmit={submit}>
  <h2 class="text-3xl">{mode === "change" ? "Change password" : "Reset password"}</h2>
  {#if message}<p role="status">{message}</p>{/if}
  {#if !message || mode === "change"}
    {#if mode === "request"}
      <label class="grid gap-1">Email<input type="email" class="ui-field" autocomplete="email" bind:value={email} required /></label>
    {:else}
      {#if mode === "change"}
        <label class="grid gap-1">Current password<input type="password" class="ui-field" autocomplete="current-password" bind:value={currentPassword} required /></label>
        <p class="text-sm text-muted">Changing your password signs you out on other devices.</p>
      {/if}
      <label class="grid gap-1">New password<input type="password" minlength="8" class="ui-field" autocomplete="new-password" bind:value={newPassword} required /></label>
      <label class="grid gap-1">Confirm password<input type="password" minlength="8" class="ui-field" autocomplete="new-password" bind:value={confirm} required /></label>
    {/if}
    <button class="ui-button ui-button--primary" disabled={busy}>{mode === "request" ? "Send reset link" : "Update password"}</button>
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if mode === "reset" && error}<a class="ui-link" href="/recover">Request a new link</a>{/if}
  {#if mode === "change"}
    <button type="button" class="ui-button" onclick={signOut} disabled={busy}>Sign out</button>
  {:else}
    <a href="/login" class="ui-link">Return to sign in</a>
  {/if}
</form>
