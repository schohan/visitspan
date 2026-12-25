<script lang="ts">
  import { onMount } from "svelte";
  import { createAuthClient } from "better-auth/client";

  let { mode, mail = false, open = false }: { mail?: boolean; open?: boolean; mode: "sign-in" | "sign-up" } = $props();
  const authClient = createAuthClient();
  let name = $state("");
  let email = $state("");
  let password = $state("");
  let error = $state("");
  let verification = $state(false);
  let pending = $state(false);
  // Keeps ?next= so an invited person returns to their invitation.
  let query = $state("");
  onMount(() => { query = window.location.search; });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = "";
    pending = true;
    try {
      const next = new URLSearchParams(window.location.search).get("next");
      const destination = next && /^\/app(?:[/?#]|$)/.test(next) ? next : "/app";
      const result = mode === "sign-up"
        ? await authClient.signUp.email({ name, email, password, callbackURL: destination })
        : await authClient.signIn.email({ email, password, callbackURL: destination });
      if (result.error?.code === "EMAIL_NOT_VERIFIED" || (!result.error && !result.data.token)) {
        verification = true;
        password = "";
      } else if (result.error) {
        error = result.error.message ?? "Could not continue";
      } else {
        window.location.assign(destination);
      }
    } catch {
      error = "Couldn’t reach Visitspan. Try again.";
    } finally {
      pending = false;
    }
  }
</script>

<form class="flex flex-col gap-5" onsubmit={submit}>
  {#if verification}
    <h1 class="text-3xl">Check your inbox</h1>
    <p>If your account needs verification, open the link sent to {email} within one hour.</p>
    <a class="ui-link" href="/login">Sign in again to request a new link</a>
  {:else}
  <h1 class="text-3xl">{mode === "sign-up" ? "Create account" : "Sign in"}</h1>
  {#if mode === "sign-up"}
    {#if !open}<p>Accounts are by invitation. Use the email address your invitation was sent to.</p>{/if}
    <p class="text-muted">Next you add your location and its camera. You can export a recording later.</p>
    <label class="flex flex-col gap-1.5 text-sm font-semibold">
      Name
      <input class="ui-field" bind:value={name} name="name" autocomplete="name" required />
    </label>
  {/if}
  <label class="flex flex-col gap-1.5 text-sm font-semibold">
    Email
    <input class="ui-field" type="email" bind:value={email} name="email" autocomplete="email" required />
  </label>
  <label class="flex flex-col gap-1.5 text-sm font-semibold">
    Password
    <input class="ui-field" type="password" minlength="8" bind:value={password} name="password" autocomplete={mode === "sign-up" ? "new-password" : "current-password"} aria-describedby={mode === "sign-up" ? "password-hint" : undefined} required />
  </label>
  {#if mode === "sign-up"}<p id="password-hint" class="-mt-3 text-sm text-muted">At least 8 characters.</p>{/if}
  {#if error}
    <p class="text-sm text-accent" role="alert">{error}</p>
  {/if}
  {#if mode === "sign-up"}
    <p class="text-xs text-muted">
      By creating an account you agree to the <a class="ui-link" href="/terms">Terms of Service</a> and acknowledge the
      <a class="ui-link" href="/privacy">Privacy Policy</a>.
    </p>
  {/if}
  <button class="ui-button ui-button--primary" disabled={pending} type="submit">
    {pending ? "Working…" : mode === "sign-up" ? "Create account" : "Sign in"}
  </button>
  {#if mode === "sign-in" && mail}<a class="ui-link w-fit text-sm" href="/recover">Forgot your password?</a>{/if}
  <p class="border-t border-line pt-5 text-sm text-muted">
    {#if mode === "sign-in"}{open ? "New to Visitspan?" : "Have an invitation?"} <a class="ui-link" href={`/signup${query}`}>Create your account</a>
    {:else}Already have an account? <a class="ui-link" href={`/login${query}`}>Sign in</a>{/if}
  </p>
  {/if}
</form>
