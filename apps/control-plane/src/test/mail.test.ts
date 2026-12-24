import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sendMail } from "@/lib/mail";

const calls: { url: string; init: RequestInit }[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ id: "accepted" });
  });
  vi.stubEnv("VISITSPAN_EMAIL_ENABLED", "true");
  vi.stubEnv("VISITSPAN_EMAIL_FROM", "test@visitspan.test");
  vi.stubEnv("RESEND_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const content = { heading: "Hello", body: "Text", action: { label: "Open", url: "http://localhost/open?a=1&b=2" }, note: "Note" };
const send = () => sendMail("guest@visitspan.test", "Hello", content);
const sent = () => JSON.parse(String(calls.at(-1)!.init.body));

it("sends to the configured server, which needs no key", async () => {
  for (const address of ["http://mail.test:8025", "http://mail.test:8025/"]) {
    vi.stubEnv("VISITSPAN_EMAIL_API_URL", address);
    await send();
    expect(calls.at(-1)!.url).toBe("http://mail.test:8025/emails");
    expect(calls.at(-1)!.init.headers).not.toHaveProperty("authorization");
  }
  vi.stubEnv("RESEND_API_KEY", "local-key");
  await send();
  expect(calls.at(-1)!.init.headers).toHaveProperty("authorization", "Bearer local-key");
  expect(sent()).toEqual({
    from: "test@visitspan.test", to: ["guest@visitspan.test"], subject: "Hello",
    text: "Text\n\nhttp://localhost/open?a=1&b=2\n\nNote", html: expect.stringContaining("<h1"),
  });
});

it("shows names people typed as text, never as HTML", async () => {
  vi.stubEnv("VISITSPAN_EMAIL_API_URL", "http://mail.test:8025");
  const typed = `<img src=x onerror="alert('1')"> & Co`;
  await sendMail("guest@visitspan.test", "Hello", { ...content, heading: typed, body: typed, note: typed });
  const { html, text } = sent();
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt; &amp; Co");
  expect(html).toContain('href="http://localhost/open?a=1&amp;b=2"');
  expect(text).toContain(typed);
});

it("sends to Resend when no server is set, and only with a key", async () => {
  await expect(send()).rejects.toThrow("RESEND_API_KEY");
  vi.stubEnv("RESEND_API_KEY", "test-only");
  await send();
  expect(calls.map((call) => call.url)).toEqual(["https://api.resend.com/emails"]);
});

it("sends nothing to an address that is not usable", async () => {
  vi.stubEnv("VISITSPAN_EMAIL_API_URL", "mail.test:8025");
  await expect(send()).rejects.toThrow("VISITSPAN_EMAIL_API_URL");
  vi.stubEnv("VISITSPAN_ENV", "production");
  vi.stubEnv("VISITSPAN_EMAIL_API_URL", "http://mail.test:8025");
  await expect(send()).rejects.toThrow("https");
  expect(calls).toEqual([]);
});
