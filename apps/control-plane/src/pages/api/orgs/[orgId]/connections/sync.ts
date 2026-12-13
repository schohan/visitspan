import type { APIRoute } from "astro";
import { syncFolder } from "@/lib/modules/premises/connections";

export const PUT: APIRoute = ({ request, params }) => syncFolder(request, params.orgId ?? "");
export const POST = PUT;
