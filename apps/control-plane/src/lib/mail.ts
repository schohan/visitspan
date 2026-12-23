import { settings } from "@/lib/settings";

export function emailEnabled() {
  return settings.emailEnabled;
}

export function mailConfig() {
  const { resendKey: key, emailFrom: from, origin } = settings;
  if (!emailEnabled() || !key || !from || (settings.environment !== "development" && !origin.startsWith("https://"))) {
    throw new Error("Check VISITSPAN_EMAIL_FROM, RESEND_API_KEY and BETTER_AUTH_URL before enabling email.");
  }
  return { key, from, origin: new URL(origin).origin };
}

export async function sendMail(to: string, subject: string, text: string, idempotencyKey?: string) {
  const { key, from } = mailConfig();
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      authorization: "Bearer " + key,
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify({ from, to: [to], subject, text }),
  });
  if (!response.ok) throw new Error("Mail provider rejected delivery");
}
