import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { nitro } from "nitro/vite";

const isVercel = Boolean(process.env.VERCEL || process.env.NITRO_PRESET === "vercel");

export default defineConfig({
  plugins: [
    tailwindcss(),
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    react(),
    nitro({
      preset: isVercel ? "vercel" : "cloudflare-module",
      ...(isVercel
        ? {}
        : {
            output: {
              dir: ".output",
              serverDir: ".output/server",
              publicDir: ".output/public",
            },
            cloudflare: {
              nodeCompat: true,
              deployConfig: true,
            },
          }),
      serverEntry: false,
      handlers: [
        { route: "/api/**", handler: fileURLToPath(new URL("./src/server.ts", import.meta.url)) },
        { route: "/_rpc/**", handler: fileURLToPath(new URL("./src/server.ts", import.meta.url)) },
      ],
      plugins: [fileURLToPath(new URL("./src/server-plugins/cron.ts", import.meta.url))],
    }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
    dedupe: ["react", "react-dom", "react-router", "@tanstack/react-query"],
  },
  server: {
    port: 8080,
  },
});
