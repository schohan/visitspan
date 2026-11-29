import type { APIRoute } from "astro";
import { createApiKey, listApiKeys } from "@/lib/modules/apikey/service";

export const GET: APIRoute = ({ request, params }) => listApiKeys(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => createApiKey(request, params.orgId ?? "");
