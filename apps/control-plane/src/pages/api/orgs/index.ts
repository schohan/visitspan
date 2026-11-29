import type { APIRoute } from "astro";
import { createOrganization } from "@/lib/modules/organization/service";

export const POST: APIRoute = ({ request }) => createOrganization(request);
