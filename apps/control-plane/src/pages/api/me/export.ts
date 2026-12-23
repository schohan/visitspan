import type { APIRoute } from "astro";
import { exportAccount } from "@/lib/modules/account/export";

export const GET: APIRoute = ({ request }) => exportAccount(request);
