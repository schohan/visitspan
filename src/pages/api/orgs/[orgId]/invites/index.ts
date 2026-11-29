import type { APIRoute } from "astro";
import { createInvite } from "@/lib/modules/invite/service";

export const POST: APIRoute = ({ request, params }) => createInvite(request, params.orgId ?? "");
