import type { APIRoute } from "astro";
import { traffic } from "@/lib/modules/premises/analytics";

export const GET: APIRoute = ({ request, params }) => traffic(request, params.orgId ?? "");
