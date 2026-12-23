import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getMongoDb } from "@/lib/db-config";
import { exampleFeature } from "@/lib/features/example/workflows/placeholder/index";

describe("mock feature folder", () => {
  it("stays a placeholder with no permissions and no collection", async () => {
    expect(exampleFeature).toEqual({ key: "example", status: "mock" });
    const db = await getMongoDb();
    expect(await db.collection("permissions").countDocuments({ key: /^example\./ })).toBe(0);
    const names = await db.listCollections().toArray();
    expect(names.map((collection) => collection.name)).not.toContain("examples");
  });

  it("keeps marketing pages away from platform modules", () => {
    const files = ["src/pages/index.astro", "src/layouts/MarketingLayout.astro", "src/marketing/Hero.svelte"];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toContain("lib/modules");
      expect(source).not.toContain("lib/features");
      expect(source).not.toContain("lib/middleware");
    }
  });
});
