import type { APIRoute } from "astro";
import { revokeInvite } from "@/lib/modules/invite/service";

export const DELETE: APIRoute = ({ request, params }) => revokeInvite(request, params.orgId ?? "", params.inviteId ?? "");
