import type { APIRoute } from "astro";
import { manageConnections } from "@/lib/modules/premises/connections";

export const GET: APIRoute = ({ request, params }) => manageConnections(request, params.orgId ?? "");
export const POST = GET;
export const DELETE = GET;
export const PATCH = GET;
