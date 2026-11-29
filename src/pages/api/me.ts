import type { APIRoute } from "astro";
import { currentProfile } from "@/lib/modules/organization/service";

export const GET: APIRoute = ({ request }) => currentProfile(request);
