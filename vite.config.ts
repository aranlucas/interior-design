import { checkLocalAuth } from "./src/lib/local-auth";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { nitro } from "nitro/vite";
import react from "@vitejs/plugin-react";
import { varlockVitePlugin } from "@varlock/vite-integration";
import { ENV } from "varlock/env";
export default defineConfig(({ command }) => {
  const local = command === "serve" && ENV.ROOMFORM_LOCAL;
  return {
    plugins: [
      varlockVitePlugin({ ssrInjectMode: "init-only" }),
      local && {
        name: "local-auth",
        configResolved(config) {
          checkLocalAuth(config.server.host, process.env);
        },
      },
      tanstackStart(),
      nitro({ preset: "node-server", compressPublicAssets: { gzip: true, brotli: true } }),
      react(),
    ],
    server:
      command === "serve" && ENV.APP_URL
        ? { allowedHosts: [new URL(ENV.APP_URL).hostname] }
        : undefined,
  };
});
