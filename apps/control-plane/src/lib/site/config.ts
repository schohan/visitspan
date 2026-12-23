import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { logError } from "@/lib/log";
import type { ConfigFileName, ConfigIssue, LegalConfig, PlansConfig, SiteConfig } from "./types";
import { parseLegalConfig, parsePlansConfig, parseSiteConfig } from "./validate";
import { settings } from "@/lib/settings";

/**
 * Public site content and plans live in JSON files so a superadmin can change
 * them without a code change. Files are re-read when their modification time
 * changes. A broken edit keeps the last good version serving.
 */

export type FileStatus<T> = {
  file: ConfigFileName;
  path: string;
  /** The version being served. Null only when no good version has ever loaded. */
  value: T | null;
  /** Problems in the file as it is on disk right now. */
  issues: ConfigIssue[];
  /** True when `value` is an older good version because the file on disk is invalid. */
  stale: boolean;
  modifiedAt: string | null;
};

export type SiteConfigSnapshot = {
  dir: string;
  site: FileStatus<SiteConfig>;
  plans: FileStatus<PlansConfig>;
  legal: FileStatus<LegalConfig>;
};

type Entry<T> = { mtimeMs: number; value: T | null; issues: ConfigIssue[] };

const cache = new Map<string, Entry<unknown>>();

/** The defaults that ship with the app. */
export function bundledConfigDir(): string {
  const candidates = [join(process.cwd(), "config"), join(process.cwd(), "apps/control-plane/config")];
  return candidates.find((dir) => existsSync(join(dir, "site.json"))) ?? candidates[0]!;
}

/**
 * The folder an operator edits. `SITE_CONFIG_DIR` points at a folder outside
 * the app, for example a mounted volume that survives a redeploy. A file that
 * is missing there falls back to the bundled default, so an operator can
 * override just plans.json.
 */
export function configDir(): string {
  const override = settings.siteConfigDir;
  if (override) return isAbsolute(override) ? override : resolve(process.cwd(), override);
  return bundledConfigDir();
}

function loadFile<T>(
  dir: string,
  file: ConfigFileName,
  parse: (input: unknown) => { value: T | null; issues: ConfigIssue[] },
): FileStatus<T> {
  const override = join(dir, file);
  const path = existsSync(override) ? override : join(bundledConfigDir(), file);
  const key = path;
  const previous = cache.get(key) as Entry<T> | undefined;

  let mtimeMs: number;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    const issues: ConfigIssue[] = [{ file, path: "$", message: `file not found at ${path}` }];
    return { file, path, value: previous?.value ?? null, issues, stale: previous?.value != null, modifiedAt: null };
  }

  let entry = previous;
  if (!entry || entry.mtimeMs !== mtimeMs) {
    let parsed: { value: T | null; issues: ConfigIssue[] };
    try {
      parsed = parse(JSON.parse(readFileSync(path, "utf8")));
    } catch (error) {
      const message = error instanceof Error ? error.message : "unreadable";
      parsed = { value: null, issues: [{ file, path: "$", message: `invalid JSON: ${message}` }] };
    }
    entry = {
      mtimeMs,
      // Keep the last good version when the new one is broken.
      value: parsed.value ?? previous?.value ?? null,
      issues: parsed.issues,
    };
    cache.set(key, entry);
    if (parsed.issues.length > 0) {
      logError({ msg: "site config invalid", file, path, issues: parsed.issues.length, first: parsed.issues[0]?.message });
    }
  }

  return {
    file,
    path,
    value: entry.value,
    issues: entry.issues,
    stale: entry.issues.length > 0 && entry.value !== null,
    modifiedAt: new Date(mtimeMs).toISOString(),
  };
}

export function loadSiteConfigSnapshot(): SiteConfigSnapshot {
  const dir = configDir();
  return {
    dir,
    site: loadFile(dir, "site.json", parseSiteConfig),
    plans: loadFile(dir, "plans.json", parsePlansConfig),
    legal: loadFile(dir, "legal.json", parseLegalConfig),
  };
}

export type PublicSite = { site: SiteConfig; plans: PlansConfig };

/** Content for the public pages. Null when a file has never loaded successfully. */
export function loadPublicSite(): PublicSite | null {
  const snapshot = loadSiteConfigSnapshot();
  if (!snapshot.site.value || !snapshot.plans.value) return null;
  return { site: snapshot.site.value, plans: snapshot.plans.value };
}

/** Legal pages. Separate from `loadPublicSite` so a bad legal.json cannot take the landing page down. */
export function loadLegal(): LegalConfig | null {
  return loadFile(configDir(), "legal.json", parseLegalConfig).value;
}

export function footerLegalPages(legal: LegalConfig | null) {
  return (legal?.pages ?? []).filter((page) => page.footer);
}

export function visiblePlans(plans: PlansConfig) {
  return plans.plans.filter((plan) => plan.visible);
}

export function resetSiteConfigCache(): void {
  cache.clear();
}
