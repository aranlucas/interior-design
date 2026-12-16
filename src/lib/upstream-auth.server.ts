import { ENV } from "varlock/env";
import { genericOAuth } from "better-auth/plugins";
import { decodeJwt } from "jose";

export const issuer = "https://auth.aranlucas.workers.dev/api/auth";
export const providerId = "sidequest";
const scopes = ["openid", "profile", "email"];
export function subjectAllowed(sub: string) {
  return !!sub && (ENV.ALLOWED_USER_SUBS ?? "").split(/[\s,]+/).includes(sub);
}

export function upstreamAuth() {
  if (!ENV.AUTH_CLIENT_ID) throw new Error("Set AUTH_CLIENT_ID.");
  if (!ENV.AUTH_CLIENT_SECRET) throw new Error("Set AUTH_CLIENT_SECRET.");
  return genericOAuth({
    config: [
      {
        providerId,
        clientId: ENV.AUTH_CLIENT_ID,
        clientSecret: ENV.AUTH_CLIENT_SECRET,
        authentication: "basic",
        discoveryUrl: issuer + "/.well-known/openid-configuration",
        authorizationUrl: issuer + "/oauth2/authorize",
        tokenUrl: issuer + "/oauth2/token",
        scopes,
        pkce: true,
        requireIdTokenVerification: true,
        disableProviderLogout: true,
        async getUserInfo(tokens) {
          // genericOAuth verifies a present ID token before invoking this hook, but also
          // invokes it for OAuth-only responses. Never resolve a profile in that case.
          if (
            !tokens.idToken ||
            !tokens.accessToken ||
            !scopes.every((scope) => tokens.scopes?.includes(scope))
          )
            return null;
          const { sub } = decodeJwt(tokens.idToken);
          if (typeof sub !== "string" || !subjectAllowed(sub)) return null;
          const response = await fetch(issuer + "/oauth2/userinfo", {
            headers: { Authorization: "Bearer " + tokens.accessToken },
            redirect: "error",
            signal: AbortSignal.timeout(15000),
          });
          if (!response.ok) return null;
          const profile = await response.json();
          if (profile?.sub !== sub) return null;
          const email = typeof profile.email === "string" && profile.email ? profile.email : null;
          return {
            sub,
            name: typeof profile.name === "string" ? profile.name : "Designer",
            email: email ?? sub + "@users.sidequest.invalid",
            emailVerified: !!email && profile.email_verified === true,
          };
        },
      },
    ],
  });
}
