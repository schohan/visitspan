export type Cta = { label: string; href: string };

export type FeatureStatus = "available" | "coming-soon";

export type SiteConfig = {
  brand: { name: string; tagline: string; description: string };
  contact: { email: string; salesEmail: string };
  hero: {
    eyebrow: string;
    headline: string;
    subheadline: string;
    primaryCta: Cta;
    secondaryCta: Cta;
    highlights: string[];
  };
  /** Who it is for. Empty in a site.json written before this section existed. */
  places: { title: string; intro: string; items: { id: string; title: string; body: string }[] };
  howItWorks: { title: string; steps: { title: string; body: string }[] };
  features: {
    title: string;
    intro: string;
    items: { id: string; title: string; body: string; status: FeatureStatus }[];
  };
  privacy: { title: string; body: string; points: string[] };
  pricing: { title: string; intro: string };
  faq: { title: string; items: { question: string; answer: string }[] };
  cta: { title: string; body: string; primary: Cta; secondary: Cta };
  footer: { note: string; links: Cta[] };
};

export type PlanAmount = {
  /** Price for one month. */
  monthly: number;
  /** Price for one month when billed yearly. */
  yearly: number;
};

export type PlanPrice = {
  /** Replaces the prices, for example "Custom". */
  label: string | null;
  unit: string | null;
  /** One entry for each of the configured currencies. Empty when `label` is shown instead. */
  amounts: Record<string, PlanAmount>;
};

export type Plan = {
  id: string;
  name: string;
  tagline: string;
  visible: boolean;
  highlighted: boolean;
  badge: string | null;
  price: PlanPrice;
  limits: { seats: number; teams: number };
  features: string[];
  cta: Cta;
};

export type PlansConfig = {
  /** ISO codes. The first is shown until a visitor chooses another. */
  currencies: string[];
  placeholder: boolean;
  notice: string;
  yearlyNote: string;
  plans: Plan[];
};

export type LegalCompany = {
  name: string;
  legalName: string;
  address: string;
  email: string;
  privacyEmail: string;
  governingLaw: string;
};

export type LegalPage = {
  slug: string;
  title: string;
  footerLabel: string;
  /** ISO date, YYYY-MM-DD. */
  updated: string;
  summary: string;
  /** Lists the page in the site footer. */
  footer: boolean;
  sections: { heading: string; paragraphs: string[] }[];
};

export type LegalConfig = {
  draft: boolean;
  draftNotice: string;
  company: LegalCompany;
  pages: LegalPage[];
};

export type ConfigFileName = "site.json" | "plans.json" | "legal.json";

export type ConfigIssue = { file: ConfigFileName; path: string; message: string };
