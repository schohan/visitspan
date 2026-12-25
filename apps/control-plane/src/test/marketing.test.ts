import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("marketing pages", () => {
  it("stay away from platform modules", () => {
    const files = [
      "src/layouts/MarketingLayout.astro",
      ...["index", "pricing", "contact", "help", "404", "[slug]"].map((page) => `src/pages/${page}.astro`),
      ...readdirSync("src/marketing").map((file) => `src/marketing/${file}`),
    ];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("lib/modules");
      expect(source, file).not.toContain("lib/features");
      expect(source, file).not.toContain("lib/middleware");
    }
  });
});
