import type { APIRoute } from "astro";
import { systemHealth } from "@/lib/modules/admin/health";

export const GET: APIRoute = ({ request }) => systemHealth(request);
