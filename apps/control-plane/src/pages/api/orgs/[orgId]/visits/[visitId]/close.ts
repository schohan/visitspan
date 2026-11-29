import type { APIRoute } from "astro";
import { closeVisit } from "@/lib/modules/premises/visits";

export const POST: APIRoute = ({ request, params }) => closeVisit(request, params.orgId ?? "", params.visitId ?? "");
