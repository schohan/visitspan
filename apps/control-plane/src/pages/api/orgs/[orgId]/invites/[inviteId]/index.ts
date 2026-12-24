import type { APIRoute } from "astro";
import { replaceInvite, revokeInvite } from "@/lib/modules/invite/service";

/** Makes a new link for the same invitation. */
export const POST: APIRoute = ({ request, params }) => replaceInvite(request, params.orgId ?? "", params.inviteId ?? "");
export const DELETE: APIRoute = ({ request, params }) => revokeInvite(request, params.orgId ?? "", params.inviteId ?? "");
