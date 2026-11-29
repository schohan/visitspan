<script lang="ts">
  let { token }: { token: string } = $props();
  let message = $state("");
  let error = $state("");

  async function accept() {
    error = "";
    message = "";
    const response = await fetch("/api/invites/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const body = await response.json();
    if (!response.ok) {
      error = body.error ?? "Could not accept the invite";
      return;
    }
    message = "Invite accepted.";
    window.location.assign("/app");
  }
</script>

<section class="flex flex-col gap-4">
  <h1 class="text-4xl">Accept invite</h1>
  <p class="text-sm text-stone-600">This joins the organization on the invite. You can belong to one organization.</p>
  {#if error}
    <p class="text-sm text-accent" role="alert">{error}</p>
  {/if}
  {#if message}
    <p class="text-sm">{message}</p>
  {/if}
  <button class="w-fit rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink" type="button" onclick={accept}>
    Accept
  </button>
</section>
