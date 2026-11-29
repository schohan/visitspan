import type { APIRoute } from "astro";
import { coverage } from "@/lib/modules/premises/coverage";

export const GET: APIRoute = ({ request, params }) => coverage(request, params.orgId ?? "");
