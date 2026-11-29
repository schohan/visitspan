import type { APIRoute } from "astro";
import { correctVisit } from "@/lib/modules/premises/visits";

export const POST: APIRoute = ({ request, params }) => correctVisit(request, params.orgId ?? "", params.visitId ?? "");
