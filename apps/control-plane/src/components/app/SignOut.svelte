<script lang="ts">
  import { createAuthClient } from "better-auth/client";

  const auth = createAuthClient();
  let busy = $state(false);
  let failed = $state(false);

  async function signOut() {
    busy = true;
    failed = false;
    try {
      const result = await auth.signOut();
      if (result.error) throw new Error();
      location.assign("/login");
    } catch {
      failed = true;
      busy = false;
    }
  }
</script>

{#if failed}<p class="text-sm text-accent" role="alert">Couldn’t sign out. Try again.</p>{/if}
<button class="ui-tab" type="button" onclick={signOut} disabled={busy}>Sign out</button>
