import type { APIRoute } from "astro";
import { cameraHealth } from "@/lib/modules/premises/cameras";

export const GET: APIRoute = ({ request, params }) => cameraHealth(request, params.orgId ?? "", params.cameraId ?? "");
