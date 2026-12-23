import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureAuth } from "./mock-oidc";
import { login } from "./auth.server";
it("retries failed discovery and caches successful discovery for later logins", async () => {
  const dir = mkdtempSync(join(tmpdir(), "room-recovery-"));
  try {
    configureAuth();
    vi.stubEnv("DATA_DIR", dir);
    const issuer = "https://auth.aranlucas.workers.dev/api/auth";
    let attempts = 0;
    vi.stubGlobal("fetch", async (input: URL | string) => {
      if (String(input).endsWith("/.well-known/openid-configuration")) {
        if (++attempts === 1) throw new Error("Temporary issuer outage");
        return Response.json({
          issuer,
          authorization_endpoint: issuer + "/oauth2/authorize",
          token_endpoint: issuer + "/oauth2/token",
          userinfo_endpoint: issuer + "/oauth2/userinfo",
          jwks_uri: issuer + "/jwks",
          id_token_signing_alg_values_supported: ["RS256"],
        });
      }
      return new Response(null, { status: 302 });
    });
    await expect(login()).rejects.toThrow(/discovery/);
    for (let i = 0; i < 2; i++) {
      const response = await login();
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toContain(issuer + "/oauth2/authorize?");
      expect(response.headers.get("set-cookie")).toBeTruthy();
    }
    expect(attempts).toBe(2);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});
