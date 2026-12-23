import { settings } from "@/lib/settings";
const metaOrigin = "https://graph.facebook.com";
const whapOrigin = "http://localhost:3010";

export function configuredWhatsAppAccount() {
  const provider = settings.whatsapp("PROVIDER") || "meta";
  const phoneNumberId = settings.whatsapp("PHONE_ID");
  if ((provider !== "meta" && provider !== "whap") || !phoneNumberId || !/^\d{4,25}$/.test(phoneNumberId)) return null;

  // Keep simulated links and queued replies separate, even if a phone ID is reused.
  return { provider, phoneNumberId, account: provider === "whap" ? "whap:" + phoneNumberId : phoneNumberId };
}

function whapBaseUrl() {
  try {
    const url = new URL(settings.whatsapp("API_BASE_URL") || whapOrigin);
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
  const publicNumber = simulated ? phoneNumberId : settings.whatsapp("PUBLIC_NUMBER").replace(/^\+/, "");
  const appSecret = settings.whatsapp("APP_SECRET");
  const verifyToken = settings.whatsapp("VERIFY_TOKEN") || null;
  const accessToken = simulated ? null : settings.whatsapp("ACCESS_TOKEN") || null;
  const version = settings.whatsapp("GRAPH_VERSION") || (simulated ? "v22.0" : "");
  const baseUrl = simulated ? whapBaseUrl() : metaOrigin;
  const hex = settings.whatsapp("STORAGE_KEY");
  const organizations = new Set(settings.whatsapp("ORGS").toLowerCase().split(",").map((id) => id.trim()).filter(Boolean));

  if (!publicNumber || !/^\d{7,15}$/.test(publicNumber) || !appSecret || (!simulated && (!verifyToken || !accessToken)) ||
    !/^v\d+\.\d+$/.test(version) || !baseUrl || !hex || !/^[a-f0-9]{64}$/i.test(hex) || organizations.size === 0) return null;

  return {
    ...identity, publicNumber, appSecret, verifyToken, accessToken, organizations,
    messagesUrl: baseUrl + "/" + version + "/" + phoneNumberId + "/messages",
    storageKey: Buffer.from(hex, "hex"),
    modelAllowed: settings.whatsapp("MODEL_ENABLED") === "1",
  };
}

export type WhatsAppConfig = NonNullable<ReturnType<typeof whatsappConfig>>;
