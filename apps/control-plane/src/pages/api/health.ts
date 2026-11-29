import type { APIRoute } from "astro";
import { healthResponse } from "@/lib/modules/health/health";

export const GET: APIRoute = () => healthResponse();
