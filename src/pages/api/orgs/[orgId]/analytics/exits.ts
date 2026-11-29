import type { APIRoute } from "astro";
import { exitCounts } from "@/lib/modules/premises/analytics";

export const GET: APIRoute = ({ request, params }) => exitCounts(request, params.orgId ?? "");
