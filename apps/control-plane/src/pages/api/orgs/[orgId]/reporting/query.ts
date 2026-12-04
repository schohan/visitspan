import type { APIRoute } from "astro";
import { queryReport } from "@/lib/features/reporting-assistant/web";

export const POST: APIRoute = ({ request, params }) => queryReport(request, params.orgId ?? "");
