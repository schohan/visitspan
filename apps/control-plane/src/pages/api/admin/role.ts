import type { APIRoute } from "astro";
import { assumeRole, exitRole } from "@/lib/modules/admin/assume";

export const POST: APIRoute = ({ request }) => assumeRole(request);
export const DELETE: APIRoute = ({ request }) => exitRole(request);
