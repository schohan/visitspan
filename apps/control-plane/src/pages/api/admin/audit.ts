import type { APIRoute } from "astro";
import { listAudit } from "@/lib/modules/admin/audit";

export const GET: APIRoute = ({ request }) => listAudit(request);
