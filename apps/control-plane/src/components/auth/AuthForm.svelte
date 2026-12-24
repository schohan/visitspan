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
  let signupHref = $state("/signup");
  onMount(() => { signupHref = `/signup${window.location.search}`; });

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

<form class="mx-auto flex max-w-md flex-col gap-4 px-6 py-16" onsubmit={submit}>
  {#if verification}
    <h1 class="text-4xl">Check your inbox</h1>
    <p>If your account needs verification, open the link sent to {email} within one hour.</p>
    <a class="ui-link" href="/login">Sign in again to request a new link</a>
  {:else}
  <h1 class="text-4xl">{mode === "sign-up" ? "Create account" : "Sign in"}</h1>
  {#if mode === "sign-up"}
    {#if !open}<p>Accounts are by invitation. Use the email address your invitation was sent to.</p>{/if}
    <p class="text-muted">Next, add your hotel and a camera. You can export a recording later. <a class="ui-link" href="/help" target="_blank" rel="noopener">View setup guide ↗</a></p>
    <label class="flex flex-col gap-1 text-sm">
      Name
      <input class="ui-field" bind:value={name} name="name" required />
    </label>
  {/if}
  <label class="flex flex-col gap-1 text-sm">
    Email
    <input class="ui-field" type="email" bind:value={email} name="email" required />
  </label>
  <label class="flex flex-col gap-1 text-sm">
    Password
    <input class="ui-field" type="password" minlength="8" bind:value={password} name="password" required />
  </label>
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
  {#if mode === "sign-in" && mail}<a class="ui-link" href="/recover">Forgot your password?</a>{/if}
  {#if mode === "sign-in"}<a class="ui-link" href={signupHref}>{open ? "New to Visitspan?" : "Have an invitation?"} Create your account</a>{/if}
  {/if}
</form>
