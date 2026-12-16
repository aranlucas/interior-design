import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as oidc from "openid-client";
import { callback, seal, unseal } from "./auth.server";

const fetchUserInfo = vi.hoisted(() =>
  vi.fn<(...args: Parameters<typeof oidc.fetchUserInfo>) => Promise<oidc.UserInfoResponse>>(),
);

vi.mock("openid-client", () => ({
  discovery: vi.fn(async () => ({})),
  None: vi.fn(),
  ClientSecretBasic: vi.fn(),
  authorizationCodeGrant: vi.fn(async () => ({
    access_token: "access-token",
    claims: () => ({ sub: "shared-auth-user" }),
  })),
  fetchUserInfo,
}));
beforeEach(() => {
  vi.stubEnv("AUTH_CLIENT_ID", "test-client");
  vi.stubEnv("AUTH_CLIENT_SECRET", "");
  vi.stubEnv("APP_URL", "https://roomform.example");
  vi.stubEnv("SESSION_SECRET", "test-session-secret-with-at-least-32-characters");
  vi.stubEnv("AUTH_ALLOWED_EMAILS", "owner@example.com, Friend@Example.com");
});
afterEach(() => vi.unstubAllEnvs());

// The shared Auth service returns email claims from UserInfo for whoever signed in there.
async function signIn(profile: Omit<oidc.UserInfoResponse, "sub">) {
  fetchUserInfo.mockResolvedValueOnce({ sub: "shared-auth-user", ...profile });
  const login = await seal({ verifier: "verifier", state: "state", nonce: "nonce" }, "10m");
  return callback(
    new Request("https://roomform.example/api/auth/callback?code=code&state=state", {
      headers: { cookie: `roomform_login=${login}` },
    }),
  );
}
const sessionToken = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("roomform_session="))
    ?.split(";")[0]
    .slice("roomform_session=".length);

it("starts a session for a verified email on the allowlist", async () => {
  const response = await signIn({ email: "friend@example.com", email_verified: true });
  expect(response.status).toBe(302);
  expect(await unseal(sessionToken(response))).toMatchObject({
    sub: "shared-auth-user",
    email: "friend@example.com",
  });
});

it.each([
  ["another account on the shared service", { email: "someone@example.com", email_verified: true }],
  [
    "an unverified claim to an allowed email",
    { email: "owner@example.com", email_verified: false },
  ],
  ["an account without an email", {}],
])("refuses %s without starting a session", async (_case, profile) => {
  const response = await signIn(profile);
  expect(response.status).toBe(403);
  expect(sessionToken(response)).toBeUndefined();
});

it("admits nobody when the allowlist is unset", async () => {
  vi.stubEnv("AUTH_ALLOWED_EMAILS", undefined);
  const response = await signIn({ email: "owner@example.com", email_verified: true });
  expect(response.status).toBe(403);
  expect(sessionToken(response)).toBeUndefined();
});
