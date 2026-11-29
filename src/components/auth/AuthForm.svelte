<script lang="ts">
  import { createAuthClient } from "better-auth/client";

  let { mode }: { mode: "sign-in" | "sign-up" } = $props();
  const authClient = createAuthClient();
  let name = $state("");
  let email = $state("");
  let password = $state("");
  let error = $state("");
  let pending = $state(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = "";
    pending = true;
    const next = new URLSearchParams(window.location.search).get("next");
    const destination = next && next.startsWith("/") && !next.startsWith("//") ? next : "/app";
    const result =
      mode === "sign-up"
        ? await authClient.signUp.email({ name, email, password, callbackURL: destination })
        : await authClient.signIn.email({ email, password, callbackURL: destination });
    pending = false;
    if (result.error) {
      error = result.error.message ?? "Could not continue";
      return;
    }
    window.location.assign(destination);
  }
</script>

<form class="mx-auto flex max-w-md flex-col gap-4 px-6 py-16" onsubmit={submit}>
  <h1 class="text-4xl">{mode === "sign-up" ? "Create account" : "Sign in"}</h1>
  {#if mode === "sign-up"}
    <label class="flex flex-col gap-1 text-sm">
      Name
      <input class="rounded-md border border-line bg-panel px-3 py-2" bind:value={name} name="name" required />
    </label>
  {/if}
  <label class="flex flex-col gap-1 text-sm">
    Email
    <input class="rounded-md border border-line bg-panel px-3 py-2" type="email" bind:value={email} name="email" required />
  </label>
  <label class="flex flex-col gap-1 text-sm">
    Password
    <input class="rounded-md border border-line bg-panel px-3 py-2" type="password" minlength="8" bind:value={password} name="password" required />
  </label>
  {#if error}
    <p class="text-sm text-accent" role="alert">{error}</p>
  {/if}
  <button class="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink disabled:opacity-60" disabled={pending} type="submit">
    {pending ? "Working…" : mode === "sign-up" ? "Create account" : "Sign in"}
  </button>
</form>
