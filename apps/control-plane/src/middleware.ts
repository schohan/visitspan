import { defineMiddleware } from "astro:middleware";
import { getAuth } from "@/lib/auth";
import { bootOnce } from "@/lib/boot";
import { jsonError, safeErrorMessage } from "@/lib/errors";
import { logError, logInfo } from "@/lib/log";
import { bodyLimitError, securityHeaders } from "@/lib/middleware/http";
import { settings } from "@/lib/settings";

export const onRequest = defineMiddleware(async (context, next) => {
  const incoming = context.request.headers.get("x-request-id")?.trim();
  const requestId = incoming && incoming.length <= 200 ? incoming : crypto.randomUUID();
  context.locals.requestId = requestId;
  const path = context.url.pathname;

  const finish = (response: Response): Response => {
    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);
    for (const [name, value] of Object.entries(securityHeaders(settings.origin.startsWith("https://"), settings.environment === "staging"))) headers.set(name, value);
    logInfo({
      requestId,
      method: context.request.method,
      path: path.startsWith("/api/auth/reset-password/") ? "/api/auth/reset-password" : path,
      status: response.status,
    });
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };

  const tooLarge = bodyLimitError(context.request);
  if (tooLarge) return finish(tooLarge);

  // These two must answer when the database does not.
  if (path === "/api/health" || path === "/api/ready") return finish(await next());

  if (path.startsWith("/api") || path.startsWith("/app")) {
    try {
      await bootOnce();
    } catch (error) {
      logError({ requestId, code: "BOOT_FAILED", msg: safeErrorMessage(error) });
      if (path.startsWith("/api")) return finish(jsonError(503, "Visitspan is not ready", "BOOT_FAILED"));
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

  return finish(await next());
});
