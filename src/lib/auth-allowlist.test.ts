import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configureAuth, signIn, signedRequest } from "./mock-oidc";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
let dir: string;
beforeEach(() => {
  vi.resetModules();
  configureAuth();
  dir = mkdtempSync(join(tmpdir(), "room-auth-"));
  vi.stubEnv("DATA_DIR", dir);
  vi.stubEnv("ALLOWED_USER_SUBS", "other, Owner friend");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("uses Basic authentication, loads the matching UserInfo profile and enforces revocation", async () => {
  const request = await signedRequest("Owner");
  const { user } = await import("./auth.server");
  expect(await user(request)).toMatchObject({
    sub: "Owner",
    name: "Designer One",
    email: "owner@example.test",
  });
  vi.stubEnv("ALLOWED_USER_SUBS", "friend");
  expect(await user(request)).toBeNull();
});

it.each([undefined, " , ", "owner"])(
  "rejects a verified email without an exact subject match (%s)",
  async (list) => {
    vi.stubEnv("ALLOWED_USER_SUBS", list);
    vi.stubEnv("AUTH_ALLOWED_EMAILS", "owner@example.test");
    const response = await signIn();
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("shared Auth user ID");
    expect(response.headers.getSetCookie().join(";")).not.toContain("session_token=");
  },
);

it("keeps the newer login cookie when a stale tab returns", async () => {
  const response = await signIn({ wrongState: true });
  expect(response.status).toBe(403);
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(await response.text()).toContain("Start again");
});

it("does not blame the allowlist when token verification fails", async () => {
  const response = await signIn({ badSignature: true });
  expect(response.status).toBe(403);
  expect(await response.text()).toContain("could not verify");
});

it("rejects signed-out requests and disallowed pre-existing sessions", async () => {
  const { requireUser } = await import("./auth.server");
  for (const cookie of [
    "",
    "roomform_session=obsolete",
    "__Secure-better-auth.session_token=obsolete",
  ]) {
    await expect(
      requireUser(new Request("https://roomform.example", { headers: { cookie } })),
    ).rejects.toMatchObject({
      status: 401,
    });
  }
});

it("rejects issuer substituted by discovery", async () => {
  await expect(signIn({ discoveryIssuer: "https://other.example" })).rejects.toThrow(/issuer/);
});
it.each([
  ["wrong state", { wrongState: true }],
  ["wrong callback issuer", { callbackIssuer: "https://other.example" }],
  ["wrong issuer", { claims: { iss: "https://other.example" } }],
  ["wrong audience", { claims: { aud: "other" } }],
  ["expired", { claims: { exp: 0 } }],
  ["wrong nonce", { claims: { nonce: "other" } }],
  ["missing nonce", { claims: { nonce: undefined } }],
  ["missing subject", { claims: { sub: undefined } }],
  ["missing scope", { scope: "profile email" }],
  ["bad signature", { badSignature: true }],
  ["missing ID token", { missing: true }],
] as const)("rejects %s", async (_, options) => {
  await rejectLogin(options);
});
async function rejectLogin(options: Parameters<typeof signIn>[0]) {
  const response = await signIn(options);
  expect(response.status).toBe(403);
  expect(response.headers.getSetCookie().join(";")).not.toContain("session_token=");
}
it.each(["RS384", "ES256"] as const)("rejects advertised %s", async (alg) => rejectLogin({ alg }));
it("rejects a mismatched UserInfo subject", async () => rejectLogin({ profileSub: "friend" }));
it("can sign in without an email", async () => {
  expect((await signIn({ noEmail: true })).status).toBe(302);
});
it("does not bind another allowed subject through the same email", async () => {
  await signedRequest("Owner");
  vi.stubEnv("ALLOWED_USER_SUBS", "Owner owner");
  await rejectLogin({ sub: "owner" });
});
it("revokes the server session on logout", async () => {
  const req = await signedRequest("Owner");
  const { logout, user } = await import("./auth.server");
  await logout(
    new Request(req, {
      method: "POST",
      headers: { cookie: req.headers.get("cookie")!, origin: new URL(req.url).origin },
    }),
  );
  expect(await user(req)).toBeNull();
});
it("requires the confidential client secret before discovery", async () => {
  vi.stubEnv("AUTH_CLIENT_SECRET", "");
  await expect(signIn()).rejects.toThrow(/AUTH_CLIENT_SECRET/);
});

it.each([
  "http://roomform.example",
  "http://localhost:3000",
  "https://localhost",
  "https://127.0.0.1",
  "https://[::1]",
])("rejects invalid web redirect origin %s", async (url) => {
  vi.stubEnv("APP_URL", url);
  await expect(signIn()).rejects.toThrow(/non-loopback HTTPS/);
});

it("accepts the documented Railway callback", async () => {
  vi.stubEnv("APP_URL", "https://roomform-production.up.railway.app");
  const { callbackUrl } = await import("./auth.server");
  expect(callbackUrl().href).toBe(
    "https://roomform-production.up.railway.app/api/auth/callback/sidequest",
  );
});

it("starts production sign-in at shared Better Auth with the registered Railway callback", async () => {
  vi.stubEnv("APP_URL", "https://roomform.up.railway.app");
  const issuer = "https://auth.aranlucas.workers.dev/api/auth";
  vi.stubGlobal("fetch", async (input: URL | string) => {
    if (String(input) === issuer + "/.well-known/openid-configuration")
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/oauth2/authorize",
        token_endpoint: issuer + "/oauth2/token",
        userinfo_endpoint: issuer + "/oauth2/userinfo",
        jwks_uri: issuer + "/jwks",
        id_token_signing_alg_values_supported: ["RS256"],
      });
    throw new Error("Unexpected provider request");
  });
  const { login } = await import("./auth.server");
  const response = await login();
  expect(response.status).toBe(302);
  const url = new URL(response.headers.get("location")!);
  expect(url.origin + url.pathname).toBe(issuer + "/oauth2/authorize");
  expect(url.searchParams.get("redirect_uri")).toBe(
    "https://roomform.up.railway.app/api/auth/callback/sidequest",
  );
});

it.each([
  "https://untrusted.example/oauth2/authorize",
  "https://auth.aranlucas.workers.dev/auth/sign-in",
])(
  "rejects an unexpected authorization endpoint before redirecting the browser to %s",
  async (endpoint) => {
    const issuer = "https://auth.aranlucas.workers.dev/api/auth";
    vi.stubGlobal("fetch", async () =>
      Response.json({
        issuer,
        authorization_endpoint: endpoint,
        token_endpoint: issuer + "/oauth2/token",
        userinfo_endpoint: issuer + "/oauth2/userinfo",
        jwks_uri: issuer + "/jwks",
        id_token_signing_alg_values_supported: ["RS256"],
      }),
    );
    const { login } = await import("./auth.server");
    await expect(login()).rejects.toThrow(/discovery/);
  },
);

it("keeps independent sessions for the same shared identity and revokes only the signed-out browser", async () => {
  const first = await signedRequest("Owner");
  const second = await signedRequest("Owner");
  const { user, logout } = await import("./auth.server");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Provider offline")));
  await logout(
    new Request(first, {
      method: "POST",
      headers: { cookie: first.headers.get("cookie")!, origin: new URL(first.url).origin },
    }),
  );
  expect(await user(first)).toBeNull();
  expect(await user(second)).toMatchObject({ sub: "Owner" });
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps production sign-in and writes on the same approved Roomform origin", async () => {
  const canonical = "https://roomform.up.railway.app";
  const alias = "https://roomform.lucasarango.space";
  vi.stubEnv("APP_URL", canonical);
  const { callbackUrl, sameOrigin } = await import("./auth.server");
  for (const origin of [alias, canonical]) {
    const req = new Request(origin, { headers: { origin } });
    expect(callbackUrl(req).origin).toBe(origin);
    expect(() => sameOrigin(req)).not.toThrow();
  }
  expect(callbackUrl(new Request("https://other.lucasarango.space")).origin).toBe(canonical);
  expect(() => sameOrigin(new Request(alias, { headers: { origin: canonical } }))).toThrow();
});

it("recognizes the exact external host behind Railway TLS termination", async () => {
  const canonical = "https://roomform.up.railway.app";
  const alias = "https://roomform.lucasarango.space";
  vi.stubEnv("APP_URL", canonical);
  const { callbackUrl, sameOrigin } = await import("./auth.server");
  const req = new Request("http://roomform.lucasarango.space/api/auth/login", {
    headers: { host: "roomform.lucasarango.space", origin: alias },
  });
  expect(callbackUrl(req).href).toBe(alias + "/api/auth/callback/sidequest");
  expect(() => sameOrigin(req)).not.toThrow();
  const untrusted = new Request("http://other.example/", {
    headers: { "x-forwarded-host": "roomform.lucasarango.space", origin: alias },
  });
  expect(callbackUrl(untrusted).origin).toBe(canonical);
  expect(() => sameOrigin(untrusted)).toThrow();
});
