import type { APIRoute } from "astro";
import { createCategory, listCategories } from "@/lib/modules/premises/people";

export const GET: APIRoute = ({ request, params }) => listCategories(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => createCategory(request, params.orgId ?? "");
