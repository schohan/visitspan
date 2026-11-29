import type { APIRoute } from "astro";
import { revokeApiKey } from "@/lib/modules/apikey/service";

export const DELETE: APIRoute = ({ request, params }) => revokeApiKey(request, params.orgId ?? "", params.keyId ?? "");
