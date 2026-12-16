import ipaddr from "ipaddr.js";
import { ENV } from "varlock/env";
import { betterAuth } from "better-auth";
import { createRemoteJWKSet } from "jose";
import { db } from "./storage.server";
import { betterAuthMigration } from "./migrations/better-auth";
import { issuer, providerId, subjectAllowed, upstreamAuth } from "./upstream-auth.server";
import type { User } from "./types";
export const devBypass = () =>
  ENV.ROOMFORM_LOCAL === true && ENV.NODE_ENV !== "production" && !ENV.VERCEL;
export const appUrl = () => {
  if (!ENV.APP_URL) throw new Error("APP_URL is not configured.");
  return new URL(ENV.APP_URL).origin;
};
export function callbackUrl() {
  const url = new URL("/api/auth/callback/" + providerId, appUrl());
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

async function createAuth() {
  const baseURL = callbackUrl().origin;
  const secret = ENV.SESSION_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("Set SESSION_SECRET to at least 32 random characters.");
  const upstream = upstreamAuth();
  const database = db();
  database.exec(betterAuthMigration);
  const auth = betterAuth({
    appName: "Roomform",
    baseURL,
    secret,
    database,
    emailAndPassword: { enabled: false },
    account: { encryptOAuthTokens: true, accountLinking: { enabled: false } },
    session: { expiresIn: 604800, disableSessionRefresh: true },
    plugins: [upstream],
  });
  // Narrow discovery's defaults before Better Auth handles any requests.
  const provider = (await auth.$context).socialProviders.find((p) => p.id === providerId);
  if (!provider?.idToken || provider.issuer !== issuer || !provider.requiresIdTokenNonce)
    throw new Error("Shared Auth discovery failed or returned an unexpected issuer.");
  provider.idToken = {
    ...provider.idToken,
    issuer,
    algorithms: ["RS256"],
    jwks: createRemoteJWKSet(new URL(issuer + "/jwks")),
  };
  return auth;
}
let instance: ReturnType<typeof createAuth> | undefined;
function getAuth() {
  return (instance ??= createAuth().catch((error) => {
    instance = undefined;
    throw error;
  }));
}
export async function user(req: Request): Promise<User | null> {
  if (devBypass()) return { sub: "local-studio", name: "Local studio" };
  if (!req.headers.get("cookie")?.includes("better-auth.session_token=")) return null;
  const session = await (await getAuth()).api.getSession({ headers: req.headers });
  if (!session) return null;
  const sub = db()
    .prepare("SELECT accountId FROM account WHERE userId=? AND providerId=?")
    .get(session.user.id, providerId)?.accountId;
  if (typeof sub !== "string" || !subjectAllowed(sub)) return null;
  return { sub, name: session.user.name, email: session.user.email };
}
export async function requireUser(req: Request) {
  const u = await user(req);
  if (!u) throw new Response("Sign in to continue.", { status: 401 });
  return u;
}
export function sameOrigin(req: Request) {
  if (req.headers.get("origin") !== appUrl())
    throw new Response("Origin not allowed.", { status: 403 });
}

export async function login() {
  const { headers, response } = await (
    await getAuth()
  ).api.signInSocial({
    body: { provider: providerId, callbackURL: appUrl() + "/", disableRedirect: true },
    returnHeaders: true,
  });
  if (!response.url) throw new Error("Shared Auth is unavailable.");
  headers.set("location", await authorizationRedirect(new URL(response.url)));
  return new Response(null, { status: 302, headers });
}
export async function callback(req: Request) {
  const url = callbackUrl();
  url.search = new URL(req.url).search;
  const response = await (await getAuth()).handler(new Request(url, { headers: req.headers }));
  if (response.headers.get("location") !== appUrl() + "/")
    return new Response(
      "Sign-in failed or this account is not allowed. Ask the owner to check your shared Auth user ID.",
      { status: 403 },
    );
  return response;
}
export async function logout(req: Request) {
  sameOrigin(req);
  return (await getAuth()).api.signOut({ headers: req.headers, asResponse: true });
}
// Better Auth returns a signed login destination as JSON for a signed-out authorization request.
// Resolve that handoff on the server so a normal browser navigation reaches the login UI.
export async function authorizationRedirect(url: URL): Promise<string> {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  if (
    response.status === 200 &&
    response.headers.get("content-type")?.includes("application/json")
  ) {
    const data: unknown = await response.json();
    if (
      data &&
      typeof data === "object" &&
      "redirect" in data &&
      data.redirect === true &&
      "url" in data &&
      typeof data.url === "string"
    ) {
      const destination = new URL(data.url, url);
      if (destination.origin !== url.origin || !destination.pathname.startsWith("/auth/"))
        throw new Error("Auth returned an unexpected login destination.");
      return destination.href;
    }
    throw new Error("Auth did not return a login destination.");
  }
  if (!response.ok && response.status !== 302 && response.status !== 303)
    throw new Error("Auth is temporarily unavailable. Please try again.");
  return url.href;
}
