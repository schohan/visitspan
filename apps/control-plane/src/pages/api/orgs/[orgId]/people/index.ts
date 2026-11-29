import type { APIRoute } from "astro";
import { createPerson, listPeople } from "@/lib/modules/premises/people";

export const GET: APIRoute = ({ request, params }) => listPeople(request, params.orgId ?? "");

export const POST: APIRoute = ({ request, params }) => createPerson(request, params.orgId ?? "");
