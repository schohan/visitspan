import { defineMiddleware } from "astro:middleware";
import { getAuth } from "@/lib/auth";
import { bootOnce } from "@/lib/boot";
import { jsonError, safeErrorMessage } from "@/lib/errors";
import { logInfo } from "@/lib/log";

export const onRequest = defineMiddleware(async (context, next) => {
  const incoming = context.request.headers.get("x-request-id")?.trim();
  const requestId = incoming && incoming.length <= 200 ? incoming : crypto.randomUUID();
  context.locals.requestId = requestId;
  const path = context.url.pathname;

  if ((path.startsWith("/api") && path !== "/api/health") || path.startsWith("/app")) {
    try {
      await bootOnce();
    } catch (error) {
      if (path.startsWith("/api")) {
        return jsonError(500, safeErrorMessage(error), "BOOT_FAILED");
      }
    }
  }

  try {
    const auth = await getAuth();
    const session = await auth.api.getSession({ headers: context.request.headers });
    context.locals.user = session?.user ?? null;
    context.locals.session = session?.session ?? null;
  } catch {
    context.locals.user = null;
    context.locals.session = null;
  }

  const response = await next();
  const headers = new Headers(response.headers);
  headers.set("x-request-id", requestId);
  logInfo({
    requestId,
    method: context.request.method,
    path: path.startsWith("/api/auth/reset-password/") ? "/api/auth/reset-password" : path,
    status: response.status,
  });
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});
