<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import type { View } from "@/lib/navigation/views";
  import Billing from "./Billing.svelte";
  import Connections from "./Connections.svelte";
  import DailyReports from "./DailyReports.svelte";
  import Dashboard from "./Dashboard.svelte";
  import LocationsPage from "./LocationsPage.svelte";
  import Members from "./Members.svelte";
  import OrganizationPage, { type Organization } from "./OrganizationPage.svelte";
  import RecordingPage from "./RecordingPage.svelte";
  import Recordings from "./Recordings.svelte";
  import ReportingChat from "./ReportingChat.svelte";
  import { Equipment } from "./equipment.svelte";

  let { organization, permissions, self, view, recordingId, open, onchanged, onrenamed }: {
    organization: Organization;
    permissions: string[];
    /** The signed-in person's id. */
    self: string;
    view: View;
    recordingId: string;
    open: (view: View, recordingId?: string) => void;
    onchanged: () => Promise<void> | void;
    onrenamed: (name: string) => void;
  } = $props();

  const can = (key: string) => permissions.includes(key);
  const organizationId = $derived(organization.id);
  const equipment = new Equipment(untrack(() => organization.id), can);
  const canConnect = $derived(["camera.manage", "camera.view", "apikey.create", "apikey.revoke"].every(can));
  let uploadRequested = $state(false);
  let showResults = $state(false);

  onMount(() => { void equipment.load(); });

  async function openRecording(id: string, results = false) {
    showResults = results;
    open("recordings", id);
    await tick();
    if (!results) {
      document.getElementById("recording-heading")?.focus({ preventScroll: true });
      return;
    }
    const review = document.getElementById("visit-review");
    review?.scrollIntoView({ block: "start" });
    review?.querySelector("summary")?.focus({ preventScroll: true });
  }

  async function openRecordings(upload: boolean) {
    uploadRequested = upload;
    open("recordings");
    await tick();
    if (!upload) document.getElementById("recordings-heading")?.focus();
  }
</script>

<section class="flex flex-col gap-6 sm:gap-8">
  <!-- Always here: it warns on every page when recordings stop arriving. -->
  {#if canConnect}
    <Connections {organizationId} cameras={equipment.cameras} locations={equipment.locations} visible={view === "sync"}
      onopen={() => open("sync")} onsetup={() => open("locations")} onrecordings={() => open("recordings")} />
  {/if}

  {#if view === "dashboard"}
    <Dashboard {organizationId} {equipment} {can} onupload={() => openRecordings(true)} onsetup={() => open("locations")}
      onopen={(id) => openRecording(id)} onrecordings={() => openRecordings(false)} />
  {:else if view === "recordings" && (recordingId || !can("camera.view"))}
    <RecordingPage {organizationId} cameras={equipment.cameras} {can} bind:showResults
      bind:recordingId={() => recordingId, (id) => open("recordings", id)} onback={() => openRecordings(false)} />
  {:else if view === "recordings"}
    <Recordings {organizationId} cameras={equipment.cameras} camerasLoaded={equipment.camerasLoaded}
      canUpload={can("camera.manage")} canProcess={can("pipeline.manage")} canReview={can("event.view")}
      canSetUpCamera={can("location.manage") || can("camera.manage")} bind:uploadRequested
      onsetup={() => open("locations")} onuploaded={() => (equipment.hasRecording = true)} onchanged={() => equipment.load()}
      onreview={(id) => openRecording(id)} onopen={(id) => openRecording(id, true)} />
  {:else if view === "reports"}
    <ReportingChat {organizationId} />
    <DailyReports {organizationId} />
  {:else if view === "locations"}
    <LocationsPage {organization} {equipment} {can} onconnect={canConnect ? () => open("sync") : undefined} onrecordings={openRecordings} />
  {:else if view === "members"}
    <Members {organizationId} {permissions} {self} />
  {:else if view === "billing"}
    <Billing {organizationId} />
  {:else if view === "organization"}
    <OrganizationPage {organization} {can} {onchanged} {onrenamed} />
  {/if}
</section>
