import type { APIRoute } from "astro";
import { listVisits } from "@/lib/modules/premises/visits";

export const GET: APIRoute = ({ request, params }) => listVisits(request, params.orgId ?? "");
