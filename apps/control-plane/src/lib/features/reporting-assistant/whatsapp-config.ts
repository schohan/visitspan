const metaOrigin = "https://graph.facebook.com";
const whapOrigin = "http://localhost:3010";

export function configuredWhatsAppAccount() {
  const provider = process.env.REPORTING_WHATSAPP_PROVIDER?.trim() || "meta";
  const phoneNumberId = process.env.REPORTING_WHATSAPP_PHONE_ID?.trim();
  if ((provider !== "meta" && provider !== "whap") || !phoneNumberId || !/^\d{4,25}$/.test(phoneNumberId)) return null;

  // Keep simulated links and queued replies separate, even if a phone ID is reused.
  return { provider, phoneNumberId, account: provider === "whap" ? "whap:" + phoneNumberId : phoneNumberId };
}

function whapBaseUrl() {
  try {
    const url = new URL(process.env.REPORTING_WHATSAPP_API_BASE_URL?.trim() || whapOrigin);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function whatsappConfig() {
  const identity = configuredWhatsAppAccount();
  if (!identity) return null;
  const { provider, phoneNumberId } = identity;
  const simulated = provider === "whap";
  const publicNumber = simulated ? phoneNumberId : process.env.REPORTING_WHATSAPP_PUBLIC_NUMBER?.trim().replace(/^\+/, "");
  const appSecret = process.env.REPORTING_WHATSAPP_APP_SECRET?.trim();
  const verifyToken = process.env.REPORTING_WHATSAPP_VERIFY_TOKEN?.trim() || null;
  const accessToken = simulated ? null : process.env.REPORTING_WHATSAPP_ACCESS_TOKEN?.trim() || null;
  const version = process.env.REPORTING_WHATSAPP_GRAPH_VERSION?.trim() || (simulated ? "v22.0" : "");
  const baseUrl = simulated ? whapBaseUrl() : metaOrigin;
  const hex = process.env.REPORTING_WHATSAPP_STORAGE_KEY?.trim();
  const organizations = new Set((process.env.REPORTING_WHATSAPP_ORGS ?? "").toLowerCase().split(",").map((id) => id.trim()).filter(Boolean));

  if (!publicNumber || !/^\d{7,15}$/.test(publicNumber) || !appSecret || (!simulated && (!verifyToken || !accessToken)) ||
    !/^v\d+\.\d+$/.test(version) || !baseUrl || !hex || !/^[a-f0-9]{64}$/i.test(hex) || organizations.size === 0) return null;

  return {
    ...identity, publicNumber, appSecret, verifyToken, accessToken, organizations,
    messagesUrl: baseUrl + "/" + version + "/" + phoneNumberId + "/messages",
    storageKey: Buffer.from(hex, "hex"),
    modelAllowed: process.env.REPORTING_WHATSAPP_MODEL_ENABLED === "1",
  };
}

export type WhatsAppConfig = NonNullable<ReturnType<typeof whatsappConfig>>;
