import type { APIRoute } from "astro";
import { getAccess, updateOrganization } from "@/lib/modules/organization/service";

export const GET: APIRoute = ({ request, params }) => getAccess(request, params.orgId ?? "");

export const PATCH: APIRoute = ({ request, params }) => updateOrganization(request, params.orgId ?? "");
