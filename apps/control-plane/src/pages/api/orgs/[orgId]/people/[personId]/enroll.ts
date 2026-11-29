import type { APIRoute } from "astro";
import { enrollPerson } from "@/lib/modules/premises/people";

export const POST: APIRoute = ({ request, params }) => enrollPerson(request, params.orgId ?? "", params.personId ?? "");
