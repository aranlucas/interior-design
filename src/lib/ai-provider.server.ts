import { createOpenAI } from "@ai-sdk/openai";
import { ENV } from "varlock/env";

// Select the endpoint and its credential together. Never fall back to sending
// the direct OpenAI key to a gateway, even with partial server configuration.
export function aiConnection() {
  const endpoint = ENV.ZEROROUTER_BASE_URL;
  const key = ENV.ZEROROUTER_API_KEY;
  if (!endpoint && !key) {
    return { baseURL: "https://api.openai.com/v1", apiKey: ENV.OPENAI_API_KEY, routed: false };
  }
  if (!endpoint || !key) throw new Error("Set both ZEROROUTER_BASE_URL and ZEROROUTER_API_KEY.");
  const url = new URL(endpoint);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.match(/\/v1\/?$/)
  )
    throw new Error(
      "Use a ZeroRouter HTTPS API endpoint ending in /v1, without credentials or query parameters.",
    );
  return { baseURL: url.href.replace(/\/$/, ""), apiKey: key, routed: true };
}

export function aiProvider() {
  const { baseURL, apiKey } = aiConnection();
  return createOpenAI({ baseURL, apiKey });
}

export function requestModel(model: string) {
  return aiConnection().routed ? `@openai/${model}` : model;
}
