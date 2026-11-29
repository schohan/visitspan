import type { APIRoute } from "astro";
import { createTeam, listTeams } from "@/lib/modules/team/service";

export const GET: APIRoute = ({ request, params }) => listTeams(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => createTeam(request, params.orgId ?? "");
