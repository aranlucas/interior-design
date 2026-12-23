import { expect, it } from "vitest";
import { parseAiConfig } from "./ai-config.server";

it.each([
  { baseURL: "https://router.example/v1", openaiApiKey: "direct-only" },
  { apiKey: "router-only" },
  { baseURL: "https://router.example/v1", apiKey: "router-only", openaiApiKey: "direct-only" },
])("rejects incomplete or mixed gateway credentials (%#)", (config) => {
  expect(() => parseAiConfig(JSON.stringify(config))).toThrow("Invalid Roomform ai.json");
});
