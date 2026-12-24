<script lang="ts">
  import { plans } from "@/lib/client";

  type Created = {
    organization: { id: string; name: string; slug: string };
    membership: { userId: string } | null;
    invite: { acceptPath: string; emailed: string } | null;
  };

  let { superadmin, requiresAnotherAdmin, oncreated, oncancel }: {
    superadmin: boolean;
    requiresAnotherAdmin: boolean;
    oncreated: (result: Created) => void;
    oncancel?: () => void;
  } = $props();

  let name = $state("");
  let customSlug = $state<string | null>(null);
  let adminEmail = $state("");
  let plan = $state("free");
  let busy = $state(false);
  let error = $state("");
  let heading = $state<HTMLHeadingElement>();
  let slugInput = $state<HTMLInputElement>();
  let adminInput = $state<HTMLInputElement>();
  const slug = $derived(customSlug ?? name.normalize("NFKD").replace(/\p{Mark}/gu, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-|-$/g, ""));

  $effect(() => { heading?.focus(); });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    error = "";
    if (!name.trim()) {
      error = "Enter an organization name.";
      return;
    }
    busy = true;
    try {
      const response = await fetch("/api/orgs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), slug, ...(adminEmail.trim() ? { adminEmail: adminEmail.trim() } : {}), ...(superadmin ? { plan } : {}) }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (result.code === "SLUG_TAKEN") {
          error = "That organization ID is already in use. Choose a different one.";
          slugInput?.focus();
        } else if (result.code === "ONE_ORG_ONLY" && superadmin) {
          error = "That administrator already belongs to an organization. Use a different email.";
          adminInput?.focus();
        } else {
          error = result.error ?? "Could not create the organization. Try again.";
        }
        return;
      }
      oncreated(result);
    } catch {
      error = "Could not confirm that the organization was created. Check your connection and try again.";
    } finally {
      busy = false;
    }
  }
</script>

<section class="mx-auto max-w-2xl py-8 sm:py-14" aria-labelledby="create-org-heading">
  <div class="ui-panel overflow-hidden">
    <header class="border-b border-line bg-[var(--ui-surface-subtle)] px-5 py-6 sm:px-8 sm:py-8">
      <h1 class="ui-page-title" id="create-org-heading" tabindex="-1" bind:this={heading}>Create an organization</h1>
      <p class="mt-2 max-w-md text-muted">Enter your hotel or group name. You’ll add individual properties as locations in the next step.</p>
    </header>
    <form class="grid gap-5 p-5 sm:p-8" onsubmit={submit} aria-busy={busy}>
      <div class="grid gap-2">
        <label class="text-sm font-semibold" for="new-org-name">Organization name</label>
        <input class="ui-field" id="new-org-name" placeholder="e.g. Grand Plaza Hotels" autocomplete="organization" bind:value={name} maxlength="80" required readonly={busy} />
      </div>
      <div class="grid gap-2">
        <label class="text-sm font-semibold" for="new-org-slug">Organization ID</label>
        <input class="ui-field" id="new-org-slug" value={slug} oninput={(event) => (customSlug = event.currentTarget.value.toLowerCase() || null)}
          placeholder="e.g. northside-community-center" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="80" autocapitalize="none"
          spellcheck="false" aria-describedby="new-org-slug-hint" required readonly={busy} bind:this={slugInput} />
        <p id="new-org-slug-hint" class="text-sm text-muted">Suggested from the name. Use lowercase letters, numbers, and hyphens.</p>
      </div>
      {#if superadmin}
        <div class="grid gap-2">
          <label class="text-sm font-semibold" for="new-org-admin">Administrator email {#if !requiresAnotherAdmin}<span class="font-normal text-muted">(optional)</span>{/if}</label>
          <input class="ui-field" id="new-org-admin" type="email" placeholder="name@example.com" bind:value={adminEmail}
            required={requiresAnotherAdmin} readonly={busy} aria-describedby="new-org-admin-hint" bind:this={adminInput} />
          <p id="new-org-admin-hint" class="text-sm text-muted">{requiresAnotherAdmin
            ? "Use the email of someone who can administer this organization."
            : "Leave blank to make yourself the administrator."}</p>
        </div>
        <div class="grid gap-2">
          <label class="text-sm font-semibold" for="new-org-plan">Plan</label>
          <select class="ui-field" id="new-org-plan" bind:value={plan} disabled={busy} aria-describedby="new-org-plan-hint">
            {#each plans as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
          </select>
          <p id="new-org-plan-hint" class="text-sm text-muted">Sets the seat and team limits. It does not charge anyone.</p>
        </div>
      {/if}
      {#if error}
        <p class="rounded-lg bg-[var(--ui-accent-soft)] px-4 py-3 text-sm text-accent" role="alert">{error}</p>
      {/if}
      <div class="flex flex-wrap gap-3 border-t border-line pt-5">
        <button class="ui-button ui-button--primary" type="submit" disabled={busy}>{busy ? "Creating organization…" : "Create organization"}</button>
        {#if oncancel}<button class="ui-button" type="button" onclick={oncancel} disabled={busy}>Cancel</button>{/if}
      </div>
    </form>
  </div>
</section>
