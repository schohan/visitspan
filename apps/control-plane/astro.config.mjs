import { fileURLToPath } from "node:url";
import node from "@astrojs/node";
import svelte from "@astrojs/svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

const src = fileURLToPath(new URL("./src", import.meta.url));

export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [svelte()],
  vite: {
    ssr: { external: ["better-auth"] },
    plugins: [tailwindcss()],
    resolve: {
      alias: {
        "@": src,
      },
    },
  },
});
