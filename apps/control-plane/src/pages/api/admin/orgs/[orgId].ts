import type { APIRoute } from "astro";
import { updateOrganizationStatus } from "@/lib/modules/organization/service";

export const PATCH: APIRoute = ({ request, params }) => updateOrganizationStatus(request, params.orgId ?? "");
