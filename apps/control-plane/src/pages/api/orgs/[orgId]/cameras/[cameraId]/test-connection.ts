import type { APIRoute } from "astro";
import { testCameraConnection } from "@/lib/modules/premises/cameras";

export const POST: APIRoute = ({ request, params }) =>
  testCameraConnection(request, params.orgId ?? "", params.cameraId ?? "");
