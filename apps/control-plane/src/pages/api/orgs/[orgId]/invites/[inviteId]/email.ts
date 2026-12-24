import type { APIRoute } from "astro";
import { resendInvite } from "@/lib/modules/invite/service";

export const POST: APIRoute = ({ request, params }) => resendInvite(request, params.orgId ?? "", params.inviteId ?? "");
