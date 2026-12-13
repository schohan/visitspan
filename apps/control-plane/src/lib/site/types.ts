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

export type PlanPrice = {
  /** Monthly price in whole currency units. Null when `label` is shown instead. */
  monthly: number | null;
  /** Monthly equivalent when billed yearly. Null when `label` is shown instead. */
  yearly: number | null;
  /** Replaces the number, for example "Custom". */
  label: string | null;
  unit: string | null;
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
  currency: string;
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
