<script lang="ts">
  import { call, messageOf } from "@/lib/client";
  import Alert from "../ui/Alert.svelte";
  import PageHeader from "../ui/PageHeader.svelte";
  import Onboarding from "./Onboarding.svelte";
  import type { Equipment } from "./equipment.svelte";

  let { organization, equipment, can, onconnect, onrecordings }: {
    organization: { id: string; name: string };
    equipment: Equipment;
    can: (permission: string) => boolean;
    onconnect: (() => void) | undefined;
    onrecordings: (upload: boolean) => void;
  } = $props();

  let error = $state("");
  let notice = $state("");

  async function testCamera(id: string) {
    error = "";
    notice = "";
    try {
      await call(`/api/orgs/${organization.id}/cameras/${id}/test-connection`, { method: "POST" });
      notice = "Camera check finished.";
      await equipment.load();
    } catch (reason) {
      error = messageOf(reason);
    }
  }
</script>

<PageHeader id="locations-heading" title="Locations and cameras" note={organization.name} />
{#if error}<Alert>{error}</Alert>{/if}
{#if notice}<Alert tone="info">{notice}</Alert>{/if}
<Onboarding organizationId={organization.id} locations={equipment.locations} cameras={equipment.cameras} hasRecording={equipment.hasRecording}
  canViewLocations={can("location.view")} canViewCameras={can("camera.view")}
  canManageLocations={can("location.manage")} canManageCameras={can("camera.manage")}
  loading={equipment.loading && !equipment.locations.length && !equipment.cameras.length} loadError={equipment.error} onretry={() => equipment.load()}
  onlocation={(item) => (equipment.locations = equipment.locations.some((old) => old.id === item.id)
    ? equipment.locations.map((old) => (old.id === item.id ? item : old)) : [...equipment.locations, item])}
  oncamera={(item) => (equipment.cameras = equipment.cameras.some((old) => old.id === item.id)
    ? equipment.cameras.map((old) => (old.id === item.id ? item : old)) : [...equipment.cameras, item])}
  ontest={testCamera} {onconnect} {onrecordings} />
