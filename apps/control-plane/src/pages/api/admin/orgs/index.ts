import type { APIRoute } from "astro";
import { listTenants } from "@/lib/modules/admin/tenants";

export const GET: APIRoute = ({ request }) => listTenants(request);
