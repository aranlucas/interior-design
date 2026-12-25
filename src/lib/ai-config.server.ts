import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const credential = z.string().trim().min(1);
// A header cannot carry spaces, line breaks or other special characters.
const apiKey = credential.regex(/^[\x21-\x7e]+$/);
const config = z.union([
  z.strictObject({ baseURL: credential, apiKey }),
  z.strictObject({ openaiApiKey: apiKey }),
]);

function readAiConfig(path: string) {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return parseAiConfig(raw);
}

export function parseAiConfig(raw: string) {
  try {
    return config.parse(JSON.parse(raw));
  } catch {
    throw new Error(
      "Invalid Roomform ai.json. Supply both baseURL and apiKey for ZeroRouter or only openaiApiKey for direct access.",
    );
  }
}

let cached: ReturnType<typeof readAiConfig> | null = null;
export function aiConfig() {
  if (cached === null) {
    cached =
      readAiConfig(join(homedir(), ".config", "roomform", "ai.json")) ??
      readAiConfig("/data/roomform-ai.json");
  }
  return cached;
}
