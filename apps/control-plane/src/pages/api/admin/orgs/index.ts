import type { APIRoute } from "astro";
import { listOrganizations } from "@/lib/modules/organization/service";

export const GET: APIRoute = ({ request }) => listOrganizations(request);
