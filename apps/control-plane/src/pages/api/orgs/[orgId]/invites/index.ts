import type { APIRoute } from "astro";
import { createInvite, listInvites } from "@/lib/modules/invite/service";

export const GET: APIRoute = ({ request, params }) => listInvites(request, params.orgId ?? "");
export const POST: APIRoute = ({ request, params }) => createInvite(request, params.orgId ?? "");
