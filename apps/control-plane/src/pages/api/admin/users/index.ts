import type { APIRoute } from "astro";
import { listUsers } from "@/lib/modules/admin/users";

export const GET: APIRoute = ({ request }) => listUsers(request);
