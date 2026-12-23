import { defineConfig } from "e2e";
import { web } from "@e2e-dev/web";
import { aiProvider } from "./tests/ai-provider.service";

export default defineConfig({
  workers: 1,
  retries: 0,
  services: { aiProvider },
  targets: [
    {
      engine: web(),
      app: {
        // A free, strict port: never test another server that happens to be running here.
        url: "http://127.0.0.1:0",
        command: {
          executable: "npm",
          args: ["run", "dev:local", "--", "--port", "{port}", "--strictPort"],
          env: ({ services }) => ({
            APP_URL: "http://127.0.0.1:{port}",
            DATA_DIR: ".data/e2e",
            // The app reads its AI key from HOME, so it must never get the developer's.
            HOME: services.aiProvider.home,
          }),
          log: ".e2e/logs/app.log",
        },
      },
    },
  ],
});
