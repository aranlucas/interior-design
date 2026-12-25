import { createOpenAI } from "@ai-sdk/openai";
import { aiConfig } from "./ai-config.server";

export const layoutModel = "gpt-6.3-astra";

export function aiConnection() {
  const config = aiConfig();
  if (!config || "openaiApiKey" in config) {
    return { baseURL: "https://api.openai.com/v1", apiKey: config?.openaiApiKey, routed: false };
  }
  const { baseURL: endpoint, apiKey: key } = config;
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
  if (!apiKey) throw new Error("Configure AI access in Roomform ai.json.");
  return createOpenAI({ baseURL, apiKey });
}

/** An error message to show or store. The key never belongs in it, even if a provider repeats it. */
export function errorMessage(error: Error) {
  let apiKey: string | undefined;
  try {
    ({ apiKey } = aiConnection());
  } catch {
    // Without valid AI settings no key was sent, and the first error still has to be reported.
  }
  return apiKey ? error.message.replaceAll(apiKey, "[key]") : error.message;
}

export function requestModel(model: string) {
  return aiConnection().routed ? `@openai/${model}` : model;
}
