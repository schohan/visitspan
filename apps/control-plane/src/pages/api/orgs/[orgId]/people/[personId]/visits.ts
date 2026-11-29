import type { APIRoute } from "astro";
import { listPersonVisits } from "@/lib/modules/premises/people";

export const GET: APIRoute = ({ request, params }) => listPersonVisits(request, params.orgId ?? "", params.personId ?? "");
