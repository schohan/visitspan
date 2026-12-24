import type { APIRoute } from "astro";
import { listLogs } from "@/lib/modules/admin/logs";

export const GET: APIRoute = ({ request }) => listLogs(request);
