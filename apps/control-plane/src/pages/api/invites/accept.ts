import type { APIRoute } from "astro";
import { acceptInvite } from "@/lib/modules/invite/service";

export const POST: APIRoute = ({ request }) => acceptInvite(request);
