import type { APIRoute } from "astro";
import { deactivateCamera, updateCamera } from "@/lib/modules/premises/cameras";

export const PATCH: APIRoute = ({ request, params }) => updateCamera(request, params.orgId ?? "", params.cameraId ?? "");

export const DELETE: APIRoute = ({ request, params }) => deactivateCamera(request, params.orgId ?? "", params.cameraId ?? "");
