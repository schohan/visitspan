import type { APIRoute } from "astro";
import { deletePerson, getPerson, updatePerson } from "@/lib/modules/premises/people";

export const GET: APIRoute = ({ request, params }) => getPerson(request, params.orgId ?? "", params.personId ?? "");

export const PATCH: APIRoute = ({ request, params }) => updatePerson(request, params.orgId ?? "", params.personId ?? "");

export const DELETE: APIRoute = ({ request, params }) => deletePerson(request, params.orgId ?? "", params.personId ?? "");
