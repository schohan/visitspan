import type { APIRoute } from "astro";
import { changeMembership } from "@/lib/modules/membership/service";

export const POST: APIRoute = ({ request, params }) =>
  changeMembership(request, params.orgId ?? "", params.membershipId ?? "");
