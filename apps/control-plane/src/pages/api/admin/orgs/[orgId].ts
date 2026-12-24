import type { APIRoute } from "astro";
import { getTenant, updateTenant } from "@/lib/modules/admin/tenants";

export const GET: APIRoute = ({ request, params }) => getTenant(request, params.orgId ?? "");

export const PATCH: APIRoute = ({ request, params }) => updateTenant(request, params.orgId ?? "");
