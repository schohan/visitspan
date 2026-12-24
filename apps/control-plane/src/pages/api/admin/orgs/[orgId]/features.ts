import type { APIRoute } from "astro";
import { setTenantFeature } from "@/lib/modules/admin/features";

export const PUT: APIRoute = ({ request, params }) => setTenantFeature(request, params.orgId ?? "");
