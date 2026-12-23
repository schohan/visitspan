import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("marketing pages", () => {
  it("stay away from platform modules", () => {
    const files = ["src/pages/index.astro", "src/layouts/MarketingLayout.astro", "src/marketing/Hero.svelte"];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toContain("lib/modules");
      expect(source).not.toContain("lib/features");
      expect(source).not.toContain("lib/middleware");
    }
  });
});
