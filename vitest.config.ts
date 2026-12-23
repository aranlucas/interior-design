import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["src/**/*.test.ts"],
          environment: "node",
          setupFiles: ["./vitest.setup.ts"],
          // Unit tests expect real authentication, whatever the calling shell exports.
          env: { ROOMFORM_LOCAL: "false" },
        },
      },
      {
        // Boots the bundle in .output, so it needs a build first.
        test: { name: "smoke", include: ["tests/**/*.smoke.test.ts"], environment: "node" },
      },
    ],
  },
});
