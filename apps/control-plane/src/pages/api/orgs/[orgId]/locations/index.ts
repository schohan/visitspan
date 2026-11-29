import type { APIRoute } from "astro";
import { createLocation, listLocations } from "@/lib/modules/premises/locations";

export const GET: APIRoute = ({ request, params }) => listLocations(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => createLocation(request, params.orgId ?? "");
