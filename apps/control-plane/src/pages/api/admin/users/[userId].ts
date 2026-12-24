import type { APIRoute } from "astro";
import { changeUser } from "@/lib/modules/admin/users";

export const POST: APIRoute = ({ request, params }) => changeUser(request, params.userId ?? "");
