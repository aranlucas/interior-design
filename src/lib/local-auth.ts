export function checkLocalAuth(
  host: string | boolean | undefined,
  env: Record<string, string | undefined>,
) {
  if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost")
    throw new Error("Local authentication requires a loopback host. Use pnpm run dev:local.");
  for (const key of ["AUTH_ALLOWED_EMAILS", "AUTH_ISSUER", "DEV_AUTH_BYPASS"])
    if (env[key] !== undefined)
      throw new Error(`Remove legacy ${key} before using local authentication.`);
}
