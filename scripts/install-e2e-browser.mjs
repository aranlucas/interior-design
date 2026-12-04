import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";

// Resolve the same Playwright package as the web engine and keep other projects' browsers.
const require = createRequire(import.meta.resolve("@e2e-dev/web"));
const cli = join(dirname(require.resolve("playwright-core/package.json")), "cli.js");
const env = { ...process.env, PLAYWRIGHT_SKIP_BROWSER_GC: "1" };
execFileSync(process.execPath, [cli, "install", "chromium", "--only-shell"], {
  env,
  stdio: "inherit",
});

if (process.platform === "linux") {
  // Check this Chromium revision even when the cache holds several revisions.
  const { chromium } = require("playwright-core");
  const chromiumDir = dirname(dirname(chromium.executablePath()));
  const shellDir = join(
    dirname(chromiumDir),
    basename(chromiumDir).replace(/^chromium-/, "chromium_headless_shell-"),
  );
  const archDir = readdirSync(shellDir).find((name) =>
    name.startsWith("chrome-headless-shell-linux"),
  );
  if (!archDir) throw new Error(`Chromium headless shell missing in ${shellDir}`);
  const libraries = execFileSync("ldd", [join(shellDir, archDir, "chrome-headless-shell")], {
    encoding: "utf8",
  });
  if (libraries.includes("not found")) {
    console.log("Installing Linux dependencies for the Chromium headless shell.");
    execFileSync(process.execPath, [cli, "install-deps", "chromium"], { env, stdio: "inherit" });
  }
}
