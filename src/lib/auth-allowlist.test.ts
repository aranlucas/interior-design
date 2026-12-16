import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const issuer = "https://auth.aranlucas.workers.dev/api/auth";
const keys = {
  RS256: await generateKeyPair("RS256"),
  RS384: await generateKeyPair("RS384"),
  ES256: await generateKeyPair("ES256"),
};
const jwks = await Promise.all(
  Object.entries(keys).map(async ([alg, key]) => ({
    ...(await exportJWK(key.publicKey)),
    alg,
    kid: alg,
  })),
);
const origin = "https://roomform.example";
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("AUTH_CLIENT_ID", "testclient");
  vi.stubEnv("AUTH_CLIENT_SECRET", "testsecret");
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
    alg?: keyof typeof keys;
    profileSub?: string;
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
    aud: "testclient",
    sub: "Owner",
    nonce: "nonce",
    ...options.claims,
  })
    .setIssuedAt()
    .setProtectedHeader({ alg, kid: alg })
    .sign(options.badSignature ? (await generateKeyPair(alg)).privateKey : keys[alg].privateKey);
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization");
    switch (String(input)) {
      case issuer + "/.well-known/openid-configuration":
        return Response.json({
          issuer: provider,
          token_endpoint: issuer + "/oauth2/token",
          jwks_uri: issuer + "/jwks",
          userinfo_endpoint: issuer + "/oauth2/userinfo",
          id_token_signing_alg_values_supported: [alg],
        });
      case issuer + "/jwks":
        return Response.json({ keys: jwks });
      case issuer + "/oauth2/token": {
        const body = new URLSearchParams(String(init?.body));
        if (
          auth !== "Basic " + btoa("testclient:testsecret") ||
          body.has("client_secret") ||
          body.has("client_id")
        )
          return Response.json({ error: "invalid_client" }, { status: 401 });
        if (
          body.get("redirect_uri") !== origin + "/api/auth/callback" ||
          body.get("grant_type") !== "authorization_code"
        )
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        return Response.json({
          access_token: "access",
          token_type: "Bearer",
          id_token: options.missing ? undefined : token,
        });
      }
      case issuer + "/oauth2/userinfo":
        if (auth !== "Bearer access") return new Response(null, { status: 401 });
        return Response.json({
          sub: options.profileSub ?? "Owner",
          name: "Designer One",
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

it("uses Basic authentication, loads the matching UserInfo profile and enforces revocation", async () => {
  const response = await signIn();
  expect(response.status).toBe(302);
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith("roomform_session="))!;
  const request = new Request(origin, { headers: { cookie } });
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

it.each(["RS384", "ES256"] as const)(
  "rejects discovery-advertised %s because the client pins RS256",
  async (alg) => {
    await expect(signIn({ alg })).rejects.toMatchObject({
      cause: { cause: { header: { alg }, expected: "RS256", reason: "client configuration" } },
    });
  },
);

it("rejects a UserInfo profile belonging to another subject", async () => {
  await expect(signIn({ profileSub: "friend" })).rejects.toMatchObject({
    cause: { cause: { attribute: "sub", expected: "Owner" } },
  });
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
  expect(callbackUrl().href).toBe("https://roomform-production.up.railway.app/api/auth/callback");
});
