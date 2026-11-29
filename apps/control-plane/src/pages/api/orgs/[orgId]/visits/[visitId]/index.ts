import type { APIRoute } from "astro";
import { getVisit } from "@/lib/modules/premises/visits";

export const GET: APIRoute = ({ request, params }) => getVisit(request, params.orgId ?? "", params.visitId ?? "");
