import type {
  ConfigFileName,
  ConfigIssue,
  Cta,
  FeatureStatus,
  LegalCompany,
  LegalConfig,
  LegalPage,
  Plan,
  PlansConfig,
  SiteConfig,
} from "./types";

type Rec = Record<string, unknown>;

const MAX_TEXT = 600;
const MAX_ITEMS = 24;
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
const ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collects every problem in a file instead of stopping at the first one. */
class Reader {
  readonly issues: ConfigIssue[] = [];

  constructor(private readonly file: ConfigFileName) {}

  fail(path: string, message: string): void {
    this.issues.push({ file: this.file, path, message });
  }

  obj(value: unknown, path: string): Rec {
    if (isRec(value)) return value;
    this.fail(path, "must be an object");
    return {};
  }

  str(value: unknown, path: string, max = MAX_TEXT): string {
    if (typeof value !== "string" || value.trim() === "") {
      this.fail(path, "must be a non-empty string");
      return "";
    }
    if (value.length > max) this.fail(path, `must be at most ${max} characters`);
    return value;
  }

  optStr(value: unknown, path: string, max = MAX_TEXT): string | null {
    if (value === null || value === undefined) return null;
    return this.str(value, path, max);
  }

  bool(value: unknown, path: string, fallback: boolean): boolean {
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    this.fail(path, "must be true or false");
    return fallback;
  }

  count(value: unknown, path: string): number {
    if (typeof value === "number" && Number.isInteger(value) && value >= 1) return value;
    this.fail(path, "must be a whole number of at least 1");
    return 1;
  }

  money(value: unknown, path: string): number {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000) return value;
    this.fail(path, "must be a number from 0 to 1000000");
    return 0;
  }

  list<T>(value: unknown, path: string, each: (item: unknown, itemPath: string) => T, min = 1): T[] {
    if (!Array.isArray(value)) {
      this.fail(path, "must be a list");
      return [];
    }
    if (value.length < min) this.fail(path, `must have at least ${min} item${min === 1 ? "" : "s"}`);
    if (value.length > MAX_ITEMS) this.fail(path, `must have at most ${MAX_ITEMS} items`);
    return value.slice(0, MAX_ITEMS).map((item, index) => each(item, `${path}[${index}]`));
  }

  strings(value: unknown, path: string, min = 1): string[] {
    return this.list(value, path, (item, itemPath) => this.str(item, itemPath, 200), min);
  }

  href(value: unknown, path: string): string {
    const text = this.str(value, path, 300);
    const safe =
      (text.startsWith("/") && !text.startsWith("//")) ||
      text.startsWith("https://") ||
      text.startsWith("http://") ||
      text.startsWith("mailto:") ||
      text.startsWith("#");
    if (text && !safe) this.fail(path, "must start with /, #, https://, http://, or mailto:");
    return safe ? text : "";
  }

  cta(value: unknown, path: string): Cta {
    const row = this.obj(value, path);
    return { label: this.str(row.label, `${path}.label`, 60), href: this.href(row.href, `${path}.href`) };
  }
}

export function parseSiteConfig(input: unknown): { value: SiteConfig | null; issues: ConfigIssue[] } {
  const r = new Reader("site.json");
  const root = r.obj(input, "$");

  const brand = r.obj(root.brand, "brand");
  const contact = r.obj(root.contact, "contact");
  const hero = r.obj(root.hero, "hero");
  const places = r.obj(root.places ?? { title: "Places", intro: "Places", items: [] }, "places");
  const how = r.obj(root.howItWorks, "howItWorks");
  const features = r.obj(root.features, "features");
  const privacy = r.obj(root.privacy, "privacy");
  const pricing = r.obj(root.pricing, "pricing");
  const faq = r.obj(root.faq, "faq");
  const cta = r.obj(root.cta, "cta");
  const footer = r.obj(root.footer, "footer");

  const value: SiteConfig = {
    brand: {
      name: r.str(brand.name, "brand.name", 60),
      tagline: r.str(brand.tagline, "brand.tagline", 120),
      description: r.str(brand.description, "brand.description", 300),
    },
    contact: {
      email: r.str(contact.email, "contact.email", 120),
      salesEmail: r.str(contact.salesEmail, "contact.salesEmail", 120),
    },
    hero: {
      eyebrow: r.str(hero.eyebrow, "hero.eyebrow", 120),
      headline: r.str(hero.headline, "hero.headline", 160),
      subheadline: r.str(hero.subheadline, "hero.subheadline"),
      primaryCta: r.cta(hero.primaryCta, "hero.primaryCta"),
      secondaryCta: r.cta(hero.secondaryCta, "hero.secondaryCta"),
      highlights: r.strings(hero.highlights, "hero.highlights", 0),
    },
    places: {
      title: r.str(places.title, "places.title", 120),
      intro: r.str(places.intro, "places.intro"),
      items: r.list(places.items, "places.items", (item, path) => {
        const row = r.obj(item, path);
        const id = r.str(row.id, `${path}.id`, 40);
        if (id && !ID_PATTERN.test(id)) r.fail(`${path}.id`, "must be lowercase letters, digits, and dashes");
        return { id, title: r.str(row.title, `${path}.title`, 100), body: r.str(row.body, `${path}.body`) };
      }, 0),
    },
    howItWorks: {
      title: r.str(how.title, "howItWorks.title", 120),
      steps: r.list(how.steps, "howItWorks.steps", (item, path) => {
        const row = r.obj(item, path);
        return { title: r.str(row.title, `${path}.title`, 100), body: r.str(row.body, `${path}.body`) };
      }),
    },
    features: {
      title: r.str(features.title, "features.title", 120),
      intro: r.str(features.intro, "features.intro"),
      items: r.list(features.items, "features.items", (item, path) => {
        const row = r.obj(item, path);
        const id = r.str(row.id, `${path}.id`, 40);
        if (id && !ID_PATTERN.test(id)) r.fail(`${path}.id`, "must be lowercase letters, digits, and dashes");
        let status: FeatureStatus = "available";
        if (row.status === "coming-soon") status = "coming-soon";
        else if (row.status !== undefined && row.status !== "available") {
          r.fail(`${path}.status`, 'must be "available" or "coming-soon"');
        }
        return { id, title: r.str(row.title, `${path}.title`, 100), body: r.str(row.body, `${path}.body`), status };
      }),
    },
    privacy: {
      title: r.str(privacy.title, "privacy.title", 120),
      body: r.str(privacy.body, "privacy.body"),
      points: r.strings(privacy.points, "privacy.points", 0),
    },
    pricing: {
      title: r.str(pricing.title, "pricing.title", 120),
      intro: r.str(pricing.intro, "pricing.intro"),
    },
    faq: {
      title: r.str(faq.title, "faq.title", 120),
      items: r.list(faq.items, "faq.items", (item, path) => {
        const row = r.obj(item, path);
        return { question: r.str(row.question, `${path}.question`, 200), answer: r.str(row.answer, `${path}.answer`, 1200) };
      }, 0),
    },
    cta: {
      title: r.str(cta.title, "cta.title", 120),
      body: r.str(cta.body, "cta.body"),
      primary: r.cta(cta.primary, "cta.primary"),
      secondary: r.cta(cta.secondary, "cta.secondary"),
    },
    footer: {
      note: r.str(footer.note, "footer.note", 200),
      links: r.list(footer.links, "footer.links", (item, path) => r.cta(item, path), 0),
    },
  };

  const ids = new Set<string>();
  value.features.items.forEach((item, index) => {
    if (ids.has(item.id)) r.fail(`features.items[${index}].id`, `duplicate id "${item.id}"`);
    ids.add(item.id);
  });

  return { value: r.issues.length === 0 ? value : null, issues: r.issues };
}

export function parsePlansConfig(input: unknown): { value: PlansConfig | null; issues: ConfigIssue[] } {
  const r = new Reader("plans.json");
  const root = r.obj(input, "$");

  const currencies = r.list(root.currencies, "currencies", (item, path) => {
    const code = r.str(item, path, 3);
    if (code && !KNOWN_CURRENCIES.has(code)) r.fail(path, "must be a three-letter currency code such as USD");
    return code;
  });
  if (new Set(currencies).size !== currencies.length) r.fail("currencies", "must not repeat a currency");

  const plans = r.list<Plan>(root.plans, "plans", (item, path) => {
    const row = r.obj(item, path);
    const id = r.str(row.id, `${path}.id`, 40);
    if (id && !ID_PATTERN.test(id)) r.fail(`${path}.id`, "must be lowercase letters, digits, and dashes");

    const price = r.obj(row.price, `${path}.price`);
    const label = r.optStr(price.label, `${path}.price.label`, 40);
    const amounts: Plan["price"]["amounts"] = {};
    if (label === null) {
      const rows = r.obj(price.amounts, `${path}.price.amounts`);
      for (const code of currencies) {
        const at = `${path}.price.amounts.${code}`;
        const amount = r.obj(rows[code], at);
        amounts[code] = { monthly: r.money(amount.monthly, `${at}.monthly`), yearly: r.money(amount.yearly, `${at}.yearly`) };
      }
    }

    const limits = r.obj(row.limits, `${path}.limits`);
    return {
      id,
      name: r.str(row.name, `${path}.name`, 60),
      tagline: r.str(row.tagline, `${path}.tagline`, 160),
      visible: r.bool(row.visible, `${path}.visible`, true),
      highlighted: r.bool(row.highlighted, `${path}.highlighted`, false),
      badge: r.optStr(row.badge, `${path}.badge`, 40),
      price: { amounts, label, unit: r.optStr(price.unit, `${path}.price.unit`, 40) },
      limits: { seats: r.count(limits.seats, `${path}.limits.seats`), teams: r.count(limits.teams, `${path}.limits.teams`) },
      features: r.strings(row.features, `${path}.features`),
      cta: r.cta(row.cta, `${path}.cta`),
    };
  });

  const seen = new Set<string>();
  plans.forEach((plan, index) => {
    if (seen.has(plan.id)) r.fail(`plans[${index}].id`, `duplicate id "${plan.id}"`);
    seen.add(plan.id);
  });
  if (plans.length > 0 && !plans.some((plan) => plan.visible)) r.fail("plans", "at least one plan must be visible");
  if (plans.filter((plan) => plan.highlighted).length > 1) r.fail("plans", "only one plan can be highlighted");

  const value: PlansConfig = {
    currencies,
    placeholder: r.bool(root.placeholder, "placeholder", true),
    notice: r.optStr(root.notice, "notice") ?? "",
    yearlyNote: r.optStr(root.yearlyNote, "yearlyNote") ?? "",
    plans,
  };
  return { value: r.issues.length === 0 ? value : null, issues: r.issues };
}

const SLUG_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const RESERVED_SLUGS = new Set(["api", "app", "login", "signup", "pricing", "contact", "help", "recover"]);
const COMPANY_TOKENS: (keyof LegalCompany)[] = ["name", "legalName", "address", "email", "privacyEmail", "governingLaw"];

/** Replaces {{name}}, {{email}}, and the other company tokens in legal text. */
export function fillCompany(text: string, company: LegalCompany): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
    (COMPANY_TOKENS as string[]).includes(key) ? company[key as keyof LegalCompany] : match,
  );
}

export function parseLegalConfig(input: unknown): { value: LegalConfig | null; issues: ConfigIssue[] } {
  const r = new Reader("legal.json");
  const root = r.obj(input, "$");
  const company = r.obj(root.company, "company");

  const value: LegalConfig = {
    draft: r.bool(root.draft, "draft", true),
    draftNotice: r.optStr(root.draftNotice, "draftNotice") ?? "",
    company: {
      name: r.str(company.name, "company.name", 60),
      legalName: r.str(company.legalName, "company.legalName", 160),
      address: r.str(company.address, "company.address", 240),
      email: r.str(company.email, "company.email", 120),
      privacyEmail: r.str(company.privacyEmail, "company.privacyEmail", 120),
      governingLaw: r.str(company.governingLaw, "company.governingLaw", 200),
    },
    pages: r.list<LegalPage>(root.pages, "pages", (item, path) => {
      const row = r.obj(item, path);
      const slug = r.str(row.slug, `${path}.slug`, 40);
      if (slug && !SLUG_PATTERN.test(slug)) r.fail(`${path}.slug`, "must be lowercase letters, digits, and dashes");
      if (RESERVED_SLUGS.has(slug)) r.fail(`${path}.slug`, `"${slug}" is used by another page`);
      const updated = r.str(row.updated, `${path}.updated`, 10);
      if (updated && !/^\d{4}-\d{2}-\d{2}$/.test(updated)) r.fail(`${path}.updated`, "must look like 2026-12-12");
      const title = r.str(row.title, `${path}.title`, 100);
      return {
        slug,
        title,
        footerLabel: r.optStr(row.footerLabel, `${path}.footerLabel`, 40) ?? title,
        updated,
        summary: r.optStr(row.summary, `${path}.summary`) ?? "",
        footer: r.bool(row.footer, `${path}.footer`, true),
        sections: r.list(row.sections, `${path}.sections`, (section, sectionPath) => {
          const s = r.obj(section, sectionPath);
          return {
            heading: r.str(s.heading, `${sectionPath}.heading`, 160),
            paragraphs: r.list(s.paragraphs, `${sectionPath}.paragraphs`, (p, pPath) => r.str(p, pPath, 3000)),
          };
        }),
      };
    }, 0),
  };

  const seen = new Set<string>();
  value.pages.forEach((page, index) => {
    if (seen.has(page.slug)) r.fail(`pages[${index}].slug`, `duplicate slug "${page.slug}"`);
    seen.add(page.slug);
  });
  return { value: r.issues.length === 0 ? value : null, issues: r.issues };
}
