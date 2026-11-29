import type { APIRoute } from "astro";
import { listMemberships } from "@/lib/modules/membership/service";

export const GET: APIRoute = ({ request, params }) => listMemberships(request, params.orgId ?? "");
