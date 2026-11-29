import type { APIRoute } from "astro";
import { deactivateLocation, updateLocation } from "@/lib/modules/premises/locations";

export const PATCH: APIRoute = ({ request, params }) => updateLocation(request, params.orgId ?? "", params.locationId ?? "");

export const DELETE: APIRoute = ({ request, params }) =>
  deactivateLocation(request, params.orgId ?? "", params.locationId ?? "");
