import { afterEach, expect, it, vi } from "vitest";
import { aiConnection } from "./ai-provider.server";
afterEach(() => vi.unstubAllEnvs());
it("never forwards a direct OpenAI credential to an incompletely configured router", () => {
  vi.stubEnv("OPENAI_API_KEY", "direct-only");
  vi.stubEnv("ZEROROUTER_BASE_URL", "https://router.example/v1");
  vi.stubEnv("ZEROROUTER_API_KEY", undefined);
  expect(() => aiConnection()).toThrow("ZEROROUTER_API_KEY");
});
it("never sends a gateway key to OpenAI if the gateway URL is missing", () => {
  vi.stubEnv("ZEROROUTER_API_KEY", "router-only");
  vi.stubEnv("ZEROROUTER_BASE_URL", undefined);
  expect(() => aiConnection()).toThrow("ZEROROUTER_BASE_URL");
});
