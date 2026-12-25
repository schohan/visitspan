import type { APIRoute } from "astro";
import { exportTraffic } from "@/lib/modules/premises/report";

export const GET: APIRoute = ({ request, params }) => exportTraffic(request, params.orgId ?? "");
