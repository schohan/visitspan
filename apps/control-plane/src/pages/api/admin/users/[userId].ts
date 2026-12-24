import type { APIRoute } from "astro";
import { changeUser, getUser } from "@/lib/modules/admin/users";

export const GET: APIRoute = ({ request, params }) => getUser(request, params.userId ?? "");
export const POST: APIRoute = ({ request, params }) => changeUser(request, params.userId ?? "");
