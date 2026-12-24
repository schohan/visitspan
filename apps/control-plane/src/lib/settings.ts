import "./load-env";

/**
 * The one place this app reads settings. Values are read when used, so a test
 * can change them. `settingsProblems` is the startup check.
 */
type Source = Record<string, string | undefined>;

export type Environment = "development" | "staging" | "production";
export type StripePlan = "team" | "platform";
export type StripeInterval = "monthly" | "yearly";

const text = (name: string): string => process.env[name]?.trim() ?? "";
const flag = (name: string, on: string): boolean => text(name) === on;

function positiveInt(name: string, fallback: number): number {
  const parsed = Number(text(name));
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback;
}

export const MAX_UPLOAD_LIMIT_MB = 4096;

export const settings = {
  get environment(): Environment { return environmentOf(process.env) ?? "production"; },
  get isProductionBuild() { return process.env.NODE_ENV === "production"; },
  get isTest() { return process.env.NODE_ENV === "test"; },

  get mongoUri() { return text("MONGODB_URI"); },
  get mongoDb() { return text("MONGODB_DB") || "visitspan"; },
  get mongoPoolSize() { return positiveInt("MONGODB_POOL_SIZE", 10); },

  get authSecret() { return text("BETTER_AUTH_SECRET"); },
  get origin() { return text("BETTER_AUTH_URL") || "http://localhost:3000"; },
  /** Anyone can sign up unless this is "invite". */
  get signupOpen() { return !flag("VISITSPAN_SIGNUP", "invite"); },
  get bootstrapEmail() { return text("BOOTSTRAP_ADMIN_EMAIL").toLowerCase(); },
  get bootstrapPassword() { return process.env.BOOTSTRAP_ADMIN_PASSWORD ?? ""; },
  get cameraKey() { return text("CAMERA_CREDENTIAL_KEY") || text("BETTER_AUTH_SECRET"); },
  /** Lets the camera test reach private addresses. For development only. */
  get cameraTestAllowPrivate() { return flag("CAMERA_TEST_ALLOW_PRIVATE", "true"); },

  get rateLimit() { return positiveInt("RATE_LIMIT_PER_WINDOW", 60); },
  /** Shared by everyone in one organization. The limit above is for one person. */
  get orgRateLimit() { return positiveInt("RATE_LIMIT_ORG_PER_WINDOW", 600); },
  get rateWindowMs() { return positiveInt("RATE_LIMIT_WINDOW_MS", 60_000); },

  get emailEnabled() { return flag("VISITSPAN_EMAIL_ENABLED", "true"); },
  get emailFrom() { return text("VISITSPAN_EMAIL_FROM"); },
  /** Resend, or a server that accepts the same requests. */
  get emailApiUrl() { return emailApiUrl(text("VISITSPAN_EMAIL_API_URL")); },
  /** Resend itself always needs a key. A local server may not. */
  get emailKeyRequired() { return keyRequired(settings.environment, text("VISITSPAN_EMAIL_API_URL")); },
  get resendKey() { return text("RESEND_API_KEY"); },

  get videoStorageDir() { return text("VIDEO_STORAGE_DIR") || "data/video-storage"; },
  get videoArtifactDir() { return text("VIDEO_ARTIFACT_DIR") || "data/video-artifacts"; },
  /** The largest browser upload, counting every file in it. */
  get uploadMaxBytes() { return Math.min(positiveInt("VIDEO_UPLOAD_MAX_MB", 1024), MAX_UPLOAD_LIMIT_MB) * 1024 * 1024; },
  get demoDetector() { return flag("VIDEO_DETECTOR", "scripted-crossing"); },
  get ffmpegPath() { return text("FFMPEG_PATH") || "ffmpeg"; },
  get ffprobePath() { return text("FFPROBE_PATH") || "ffprobe"; },

  get logDir() { return text("LOG_DIR") || "data/logs"; },

  get siteConfigDir() { return text("SITE_CONFIG_DIR"); },

  get openAiKey() { return text("REPORTING_OPENAI_API_KEY"); },
  get openAiModel() { return text("REPORTING_OPENAI_MODEL"); },
  /** Questions sent to the AI model each calendar month, for the whole server. */
  get aiMonthlyRequests() { return positiveInt("REPORTING_AI_MONTHLY_REQUESTS", 1000); },
  get reportingWorkerOnce() { return flag("REPORTING_WORKER_ONCE", "1"); },
  whatsapp(name: "PROVIDER" | "API_BASE_URL" | "ORGS" | "PHONE_ID" | "PUBLIC_NUMBER" | "APP_SECRET" | "VERIFY_TOKEN" | "ACCESS_TOKEN" | "GRAPH_VERSION" | "STORAGE_KEY" | "MODEL_ENABLED") {
    return text(`REPORTING_WHATSAPP_${name}`);
  },

  get stripeSecret() { return text("STRIPE_SECRET_KEY"); },
  get stripeWebhookSecret() { return text("STRIPE_WEBHOOK_SECRET"); },
  stripePrice(plan: string, interval: string) { return text(`STRIPE_${plan.toUpperCase()}_${interval.toUpperCase()}`); },
};

const RESEND_URL = "https://api.resend.com";
const emailApiUrl = (value: string): string => (value || RESEND_URL).replace(/\/+$/, "");
const keyRequired = (environment: Environment | null, value: string): boolean =>
  environment === "production" || emailApiUrl(value) === RESEND_URL;

/** Null when mail can go there. Emails carry sign-in links, so production needs https. */
export function emailApiProblem(environment: Environment | null, value: string): string | null {
  const url = URL.parse(emailApiUrl(value));
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return "VISITSPAN_EMAIL_API_URL must be an http or https address without a user, password or query.";
  }
  return environment === "production" && url.protocol !== "https:" ? "VISITSPAN_EMAIL_API_URL must use https in production." : null;
}

/** A production build that does not name its environment gets the strict rules. */
function environmentOf(source: Source): Environment | null {
  const name = source.VISITSPAN_ENV?.trim();
  if (!name) return source.NODE_ENV === "production" ? "production" : "development";
  return name === "development" || name === "staging" || name === "production" ? name : null;
}

/** Every missing or unsafe setting, by name. Never includes a value. */
export function settingsProblems(source: Source = process.env): string[] {
  const read = (name: string) => source[name]?.trim() ?? "";
  const problems: string[] = [];
  const check = (ok: boolean, message: string) => { if (!ok) problems.push(message); };

  const environment = environmentOf(source);
  check(environment !== null, "VISITSPAN_ENV must be development, staging or production.");
  check(read("MONGODB_URI") !== "", "MONGODB_URI is required.");
  check(read("BETTER_AUTH_SECRET") !== "", "BETTER_AUTH_SECRET is required.");
  check(["", "invite", "open"].includes(read("VISITSPAN_SIGNUP")), "VISITSPAN_SIGNUP must be invite or open.");
  const upload = read("VIDEO_UPLOAD_MAX_MB");
  check(upload === "" || (Number(upload) >= 1 && Number(upload) <= MAX_UPLOAD_LIMIT_MB), `VIDEO_UPLOAD_MAX_MB must be from 1 to ${MAX_UPLOAD_LIMIT_MB}.`);
  const emailProblem = emailApiProblem(environment, read("VISITSPAN_EMAIL_API_URL"));
  if (emailProblem) problems.push(emailProblem);
  if (environment === "development") return problems;

  const database = read("MONGODB_DB") || "visitspan";
  check(/^mongodb(\+srv)?:\/\/[^/@]+@/.test(read("MONGODB_URI")), "MONGODB_URI must sign in with a user and password.");
  if (environment === "staging") check(database.endsWith("-staging"), "MONGODB_DB must end in -staging in staging.");
  else check(!/-(dev|test|staging)$/.test(database), "MONGODB_DB names another environment's database.");
  check(read("BETTER_AUTH_SECRET").length >= 32, "BETTER_AUTH_SECRET must be at least 32 characters.");
  check(read("BETTER_AUTH_URL").startsWith("https://"), "BETTER_AUTH_URL must be the public https:// address.");
  check(read("CAMERA_CREDENTIAL_KEY").length >= 32, "CAMERA_CREDENTIAL_KEY must be at least 32 characters.");
  check(read("VISITSPAN_EMAIL_ENABLED") === "true", "VISITSPAN_EMAIL_ENABLED must be true, because accounts need a verified email address.");
  for (const name of ["VISITSPAN_EMAIL_FROM", "VIDEO_STORAGE_DIR", "VIDEO_ARTIFACT_DIR"]) {
    check(read(name) !== "", `${name} is required.`);
  }
  check(read("RESEND_API_KEY") !== "" || !keyRequired(environment, read("VISITSPAN_EMAIL_API_URL")), "RESEND_API_KEY is required.");
  check(read("VIDEO_DETECTOR") === "", "VIDEO_DETECTOR must be empty. The demo detector invents people.");
  check(read("CAMERA_TEST_ALLOW_PRIVATE") !== "true", "CAMERA_TEST_ALLOW_PRIVATE is for development only.");
  return problems;
}

/** Why a command meant for a developer's own database must not change this one. Null when it may. */
export function localDatabaseProblem(source: Source = process.env): string | null {
  const environment = environmentOf(source);
  const database = source.MONGODB_DB?.trim() || "visitspan";
  const hosts = /^mongodb(?:\+srv)?:\/\/(?:[^/@]*@)?([^/?]+)/.exec(source.MONGODB_URI?.trim() ?? "")?.[1]?.split(",") ?? [];
  const here = hosts.length > 0 && hosts.every((host) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host));
  if (environment === "development" && !database.endsWith("-staging") && (here || /-(dev|test)$/.test(database))) return null;
  return `This command is for a development database, and ${database} does not look like one. On a server, \`visitspan deploy\` takes a backup and runs the migrations.`;
}

export function assertSettings(): void {
  const problems = settingsProblems();
  if (problems.length > 0) throw new Error(`Visitspan cannot start:\n- ${problems.join("\n- ")}`);
}
