export function emailEnabled() {
  return process.env.VISITSPAN_EMAIL_ENABLED === "true";
}

export function mailConfig() {
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.VISITSPAN_EMAIL_FROM?.trim();
  const origin = process.env.BETTER_AUTH_URL;
  if (!emailEnabled() || !key || !from || !origin || (process.env.NODE_ENV === "production" && !origin.startsWith("https://"))) {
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
