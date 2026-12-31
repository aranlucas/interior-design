import { defineRailway, github, project, service, volume } from "railway/iac";

export const buildCommand = "ROOMFORM_LOCAL=true pnpm run build";

export default defineRailway(() => {
  const roomformSqlite = volume("roomform-sqlite", {
    alerts: { usage: { "100": {}, "80": {}, "95": {} } },
    allowOnlineResize: true,
    region: "us-west2",
    sizeMB: 1000,
  });
  const roomform = service("roomform", {
    source: github("aranlucas/interior-design", { branch: "main", checkSuites: false }),
    start: "pnpm start",
    healthcheck: "/api/health",
    healthcheckTimeout: 120,
    build: {
      buildCommand,
      buildEnvironment: "V3",
      builder: "RAILPACK",
      watchPatterns: [
        "**",
        "!/.github/",
        "/.github/**",
        "!/.github/workflows/",
        "!/.github/workflows/**",
        "!/.github/dependabot.yml",
        "!/.github/dependabot.yaml",
      ],
    },
    replicas: { "us-west2": 1 },
    deploy: {
      restartPolicyType: "ON_FAILURE",
      restartPolicyMaxRetries: 3,
      limitOverride: { containers: { cpu: 0.5, memoryBytes: 1000000000 } },
      sleepApplication: true,
    },
    cdn: { enabled: true },
    volumeMounts: { "/data": roomformSqlite },
  });

  return project("roomform-storage", {
    variables: { managed: false },
    resources: [roomform, roomformSqlite],
  });
});
