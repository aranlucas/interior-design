import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const issuer = "https://auth.aranlucas.workers.dev/api/auth";
const keys = await generateKeyPair("RS256");
const origin = "https://roomform.example";
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("AUTH_CLIENT_ID", "test-client");
  vi.stubEnv("AUTH_CLIENT_SECRET", "");
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("SESSION_SECRET", "test-session-secret-with-at-least-32-characters");
  vi.stubEnv("ALLOWED_USER_SUBS", "other, Owner friend");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function signIn(
  options: {
    discoveryIssuer?: string;
    alg?: string;
    claims?: Record<string, unknown>;
    badSignature?: boolean;
    missing?: boolean;
  } = {},
) {
  const { callback, seal } = await import("./auth.server");
  const alg = options.alg ?? "RS256";
  const provider = options.discoveryIssuer ?? issuer;
  const token = await new SignJWT({
    exp: Math.floor(Date.now() / 1000) + 300,
    iss: provider,
    aud: "test-client",
    sub: "Owner",
    nonce: "nonce",
    name: "Designer One",
    ...options.claims,
  })
    .setIssuedAt()
    .setProtectedHeader({ alg })
    .sign(options.badSignature ? (await generateKeyPair(alg)).privateKey : keys.privateKey);
  vi.stubGlobal("fetch", async (input: string | URL) => {
    switch (String(input)) {
      case issuer + "/.well-known/openid-configuration":
        return Response.json({
          issuer: provider,
          token_endpoint: issuer + "/token",
          jwks_uri: issuer + "/jwks",
          userinfo_endpoint: issuer + "/userinfo",
          id_token_signing_alg_values_supported: [alg],
        });
      case issuer + "/jwks":
        return Response.json({ keys: [await exportJWK(keys.publicKey)] });
      case issuer + "/token":
        return Response.json({
          access_token: "access",
          token_type: "Bearer",
          id_token: options.missing ? undefined : token,
        });
      case issuer + "/userinfo":
        return Response.json({
          sub: options.claims?.sub ?? "Owner",
          email: "owner@example.test",
          email_verified: true,
        });
      default:
        throw new Error("Unexpected provider request");
    }
  });
  const login = await seal({ verifier: "verifier", state: "state", nonce: "nonce" }, "10m");
  return callback(
    new Request(origin + "/api/auth/callback?code=code&state=state", {
      headers: { cookie: "roomform_login=" + login },
    }),
  );
}

it("starts a session from signed claims without requiring email and enforces revocation", async () => {
  const response = await signIn();
  expect(response.status).toBe(302);
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith("roomform_session="))!;
  const request = new Request(origin, { headers: { cookie } });
  const { user } = await import("./auth.server");
  expect(await user(request)).toMatchObject({ sub: "Owner", name: "Designer One" });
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
    expect(response.headers.get("set-cookie")).not.toContain("roomform_session=");
  },
);

it("rejects signed-out requests and disallowed pre-existing sessions", async () => {
  const { requireUser, seal } = await import("./auth.server");
  for (const cookie of ["", "roomform_session=" + (await seal({ sub: "removed" }))]) {
    await expect(requireUser(new Request(origin, { headers: { cookie } }))).rejects.toMatchObject({
      status: 401,
    });
  }
});

it.each([
  ["issuer substituted by discovery", { discoveryIssuer: "https://other.example" }],
  ["RS384 advertised by discovery", { alg: "RS384" }],
  ["wrong issuer", { claims: { iss: "https://other.example" } }],
  ["wrong audience", { claims: { aud: "other" } }],
  ["expired", { claims: { exp: 0 } }],
  ["wrong nonce", { claims: { nonce: "other" } }],
  ["missing nonce", { claims: { nonce: undefined } }],
  ["missing subject", { claims: { sub: undefined } }],
  ["bad signature", { badSignature: true }],
  ["missing ID token", { missing: true }],
] as const)("rejects %s", async (_, options) => {
  await expect(signIn(options)).rejects.toThrow();
});
