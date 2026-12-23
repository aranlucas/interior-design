import { expect, vi } from "vitest";
import { createHash } from "node:crypto";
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
export function configureAuth() {
  vi.stubEnv("AUTH_CLIENT_ID", "testclient");
  vi.stubEnv("AUTH_CLIENT_SECRET", "testsecret");
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("SESSION_SECRET", "test-session-secret-with-at-least-32-characters");
}
export async function signIn(
  options: {
    discoveryIssuer?: string;
    callbackIssuer?: string;
    wrongState?: boolean;
    alg?: keyof typeof keys;
    profileSub?: string;
    claims?: Record<string, unknown>;
    badSignature?: boolean;
    missing?: boolean;
    scope?: string;
    sub?: string;
    noEmail?: boolean;
  } = {},
) {
  const { callback, login } = await import("./auth.server");
  const alg = options.alg ?? "RS256";
  const provider = options.discoveryIssuer ?? issuer;
  let params: URLSearchParams;
  const sub = options.sub ?? "Owner";
  const issue = async () =>
    await new SignJWT({
      exp: Math.floor(Date.now() / 1000) + 300,
      iss: provider,
      aud: "testclient",
      sub,
      nonce: params.get("nonce"),
      auth_time: Math.floor(Date.now() / 1000),
      acr: "0",
      at_hash: createHash("sha256").update("access").digest().subarray(0, 16).toString("base64url"),
      ...options.claims,
    })
      .setIssuedAt()
      .setProtectedHeader({ alg, kid: alg })
      .sign(options.badSignature ? (await generateKeyPair(alg)).privateKey : keys[alg].privateKey);
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization");
    const url = new URL(String(input));
    if (url.pathname === "/api/auth/oauth2/authorize") {
      params = url.searchParams;
      return new Response(null, { status: 302 });
    }
    switch (String(input)) {
      case issuer + "/.well-known/openid-configuration":
        return Response.json({
          issuer: provider,
          authorization_response_iss_parameter_supported: true,
          authorization_endpoint: issuer + "/oauth2/authorize",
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
          body.get("redirect_uri") !== origin + "/api/auth/callback/sidequest" ||
          createHash("sha256")
            .update(body.get("code_verifier") ?? "")
            .digest("base64url") !== params.get("code_challenge") ||
          body.get("grant_type") !== "authorization_code"
        )
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        return Response.json({
          access_token: "access",
          token_type: "Bearer",
          id_token: options.missing ? undefined : await issue(),
          scope: options.scope ?? "openid profile email",
        });
      }
      case issuer + "/oauth2/userinfo":
        if (auth !== "Bearer access") return new Response(null, { status: 401 });
        return Response.json({
          sub: options.profileSub ?? sub,
          name: "Designer One",
          email: options.noEmail ? undefined : sub.toLowerCase() + "@example.test",
          email_verified: true,
        });
      default:
        throw new Error("Unexpected provider request");
    }
  });
  const start = await login();
  const url = new URL(start.headers.get("location")!);
  expect(url.searchParams.get("redirect_uri")).toBe(origin + "/api/auth/callback/sidequest");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("nonce")).toBeTruthy();
  expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
  const redirect = new URL(url.searchParams.get("redirect_uri")!);
  redirect.searchParams.set("code", "code");
  redirect.searchParams.set("iss", options.callbackIssuer ?? issuer);
  redirect.searchParams.set(
    "state",
    options.wrongState ? "invalid" : url.searchParams.get("state")!,
  );
  return callback(new Request(redirect, { headers: { cookie: cookies(start) } }));
}
export function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}
export async function signedRequest(sub: string) {
  const response = await signIn({ sub });
  expect(response.status).toBe(302);
  return new Request(origin, { headers: { cookie: cookies(response) } });
}
