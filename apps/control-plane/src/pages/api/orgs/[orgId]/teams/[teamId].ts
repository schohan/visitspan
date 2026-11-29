import type { APIRoute } from "astro";
import { updateTeam } from "@/lib/modules/team/service";

export const PATCH: APIRoute = ({ request, params }) => updateTeam(request, params.orgId ?? "", params.teamId ?? "");
