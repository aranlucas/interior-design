import ipaddr from "ipaddr.js";
import { ENV } from "varlock/env";
import * as oidc from "openid-client";
import { EncryptJWT, jwtDecrypt } from "jose";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { sharedAuth } from "./shared-auth";
import { db } from "./storage.server";
import type { User } from "./types";
const issuer = sharedAuth + "/api/auth";
export const devBypass = () =>
  ENV.ROOMFORM_LOCAL === true && ENV.NODE_ENV !== "production" && !ENV.VERCEL;
function key() {
  const secret = ENV.SESSION_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("Set SESSION_SECRET to at least 32 random characters.");
  return createHash("sha256").update(secret).digest();
}
function cookie(req: Request, name: string) {
  return req.headers
    .get("cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}
export const appUrl = () => {
  if (!ENV.APP_URL) throw new Error("APP_URL is not configured.");
  return new URL(ENV.APP_URL).origin;
};
function browserOrigin(req?: Request) {
  const canonical = appUrl();
  // Railway terminates TLS before the request reaches the Node server.
  if (canonical === "https://roomform.up.railway.app" && req) {
    const host = req.headers.get("host") ?? new URL(req.url).host;
    if (host === "roomform.lucasarango.space") return "https://roomform.lucasarango.space";
  }
  return canonical;
}
export function callbackUrl(req?: Request) {
  const url = new URL("/api/auth/callback/sidequest", browserOrigin(req));
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  if (
    url.protocol !== "https:" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    (ipaddr.isValid(host) && ipaddr.process(host).range() === "loopback")
  )
    throw new Error("Shared Auth requires a non-loopback HTTPS origin for APP_URL.");
  return url;
}
function setCookie(name: string, value: string, age: number) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}; Secure`;
}
async function seal(data: Record<string, string>) {
  return new EncryptJWT(data)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .encrypt(key());
}
async function unseal(token?: string) {
  if (!token) return null;
  try {
    return (await jwtDecrypt(token, key())).payload;
  } catch {
    return null;
  }
}

const sessionCookie = "__Host-roomform_session_token";
const loginCookie = "__Host-roomform_login";
const sessionSeconds = 7 * 24 * 60 * 60;
function sessionKey(token: string) {
  return createHmac("sha256", key()).update(token).digest("hex");
}
export async function user(req: Request): Promise<User | null> {
  if (devBypass()) return { sub: "local-studio", name: "Local studio" };
  const token = cookie(req, sessionCookie);
  if (!token) return null;
  const row = db()
    .prepare("SELECT sub, name, email FROM roomform_sessions WHERE id=? AND expires>?")
    .get(sessionKey(token), Date.now());
  if (!row || typeof row.sub !== "string" || !subjectAllowed(row.sub)) return null;
  return {
    sub: row.sub,
    name: String(row.name),
    email: typeof row.email === "string" ? row.email : undefined,
  };
}
export async function logout(req: Request) {
  sameOrigin(req);
  const token = cookie(req, sessionCookie);
  if (token) db().prepare("DELETE FROM roomform_sessions WHERE id=?").run(sessionKey(token));
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": setCookie(sessionCookie, "", 0) },
  });
}
export async function requireUser(req: Request) {
  const u = await user(req);
  if (!u) throw new Response("Sign in to continue.", { status: 401 });
  return u;
}
export function sameOrigin(req: Request) {
  if (req.headers.get("origin") !== browserOrigin(req))
    throw new Response("Origin not allowed.", { status: 403 });
}
function subjectAllowed(sub: string) {
  return !!sub && (ENV.ALLOWED_USER_SUBS ?? "").split(/[\s,]+/).includes(sub);
}
let discovery: Promise<oidc.Configuration> | undefined;
function config() {
  if (!ENV.AUTH_CLIENT_ID)
    throw new Error("Register this app with your Auth service and set AUTH_CLIENT_ID.");
  if (!ENV.AUTH_CLIENT_SECRET)
    throw new Error("Set AUTH_CLIENT_SECRET for the shared Auth web client.");
  return (discovery ??= oidc
    .discovery(
      new URL(issuer),
      ENV.AUTH_CLIENT_ID,
      { id_token_signed_response_alg: "RS256" },
      oidc.ClientSecretBasic(ENV.AUTH_CLIENT_SECRET),
      { execute: [oidc.enableNonRepudiationChecks] },
    )
    .then((client) => {
      const metadata = client.serverMetadata();
      if (
        metadata.authorization_endpoint !== issuer + "/oauth2/authorize" ||
        metadata.token_endpoint !== issuer + "/oauth2/token" ||
        metadata.userinfo_endpoint !== issuer + "/oauth2/userinfo" ||
        metadata.jwks_uri !== issuer + "/jwks"
      )
        throw new Error("Unexpected shared Auth endpoints.");
      return client;
    })
    .catch((error) => {
      discovery = undefined;
      throw new Error("Shared Auth discovery failed or returned an unexpected issuer.", {
        cause: error,
      });
    }));
}
export async function login(req?: Request) {
  const redirect = callbackUrl(req);
  const c = await config();
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = randomBytes(24).toString("hex");
  const url = oidc.buildAuthorizationUrl(c, {
    redirect_uri: redirect.href,
    scope: "openid profile email",
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    state,
    nonce,
  });
  const loginToken = await seal({ verifier, state, nonce });
  return new Response(null, {
    status: 302,
    headers: {
      // Only the browser can send the existing Shared Auth session to the issuer.
      Location: url.href,
      "Cache-Control": "no-store",
      "Set-Cookie": setCookie(loginCookie, loginToken, 600),
    },
  });
}

async function identity(req: Request) {
  const p = await unseal(cookie(req, loginCookie));
  if (
    !p ||
    typeof p.verifier !== "string" ||
    typeof p.state !== "string" ||
    typeof p.nonce !== "string"
  )
    return "login_expired";
  const url = callbackUrl(req);
  url.search = new URL(req.url).search;
  // A callback from an older tab must not consume the current login cookie.
  if (url.searchParams.get("state") !== p.state) return "state_mismatch";
  const client = await config();
  const tokens = await oidc.authorizationCodeGrant(client, url, {
    pkceCodeVerifier: p.verifier,
    expectedState: p.state,
    expectedNonce: p.nonce,
    idTokenExpected: true,
  });
  const sub = tokens.claims()?.sub;
  const scopes = tokens.scope?.split(" ");
  if (!sub) return "missing_subject";
  if (!subjectAllowed(sub)) return "account_denied";
  if (!["openid", "profile", "email"].every((scope) => scopes?.includes(scope)))
    return "missing_scope";
  const profile = await oidc.fetchUserInfo(client, tokens.access_token, sub);
  return {
    sub,
    name: typeof profile.name === "string" ? profile.name : "Designer",
    email: typeof profile.email === "string" && profile.email ? profile.email : undefined,
  };
}

export async function callback(req: Request) {
  const headers = new Headers({
    "Set-Cookie": setCookie(loginCookie, "", 0),
    "Cache-Control": "no-store",
  });
  function denied(reason: string) {
    // Never log the callback URL, provider response, tokens or account details.
    console.warn("Roomform sign-in failed", reason);
    if (reason === "state_mismatch") headers.delete("Set-Cookie");
    const message =
      reason === "account_denied"
        ? "This account is not allowed. Ask the owner to check your shared Auth user ID."
        : reason === "login_expired" || reason === "state_mismatch"
          ? "This sign-in attempt expired or belongs to another tab. Start again from Roomform."
          : "Roomform could not verify your sign-in. Please try again or contact the owner.";
    return new Response(message, { status: 403, headers });
  }
  const profile = await identity(req).catch((error: unknown) => {
    if (error instanceof oidc.ResponseBodyError && error.error === "invalid_client")
      return "invalid_client";
    if (error instanceof oidc.ClientError) return "oidc_validation_failed";
    return "provider_error";
  });
  if (typeof profile === "string") return denied(profile);
  const database = db();
  const now = Date.now();
  database.prepare("DELETE FROM roomform_sessions WHERE expires<=?").run(now);
  // Never associate two shared identities via the same email.
  if (
    profile.email &&
    database
      .prepare("SELECT 1 FROM roomform_sessions WHERE email=? AND sub<>?")
      .get(profile.email, profile.sub)
  )
    return denied("identity_conflict");
  const token = randomBytes(32).toString("base64url");
  database
    .prepare("INSERT INTO roomform_sessions(id, sub, name, email, expires) VALUES(?,?,?,?,?)")
    .run(
      sessionKey(token),
      profile.sub,
      profile.name,
      profile.email ?? null,
      now + sessionSeconds * 1000,
    );
  headers.append("Set-Cookie", setCookie(sessionCookie, token, sessionSeconds));
  headers.set("Location", "/");
  return new Response(null, { status: 302, headers });
}
