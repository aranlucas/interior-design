import { expect, it } from "vitest";
import { parseAiConfig } from "./ai-config.server";

it.each([
  { baseURL: "https://router.example/v1", openaiApiKey: "direct-only" },
  { apiKey: "router-only" },
  { baseURL: "https://router.example/v1", apiKey: "router-only", openaiApiKey: "direct-only" },
  { openaiApiKey: "broken\nkey" },
])("rejects incomplete, mixed or broken gateway credentials (%#)", (config) => {
  expect(() => parseAiConfig(JSON.stringify(config))).toThrow("Invalid Roomform ai.json");
});
