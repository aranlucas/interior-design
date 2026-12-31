import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

// Boots the bundle exactly as Railway does, with throwaway data and no credentials.
const directory = mkdtempSync(join(tmpdir(), "roomform-smoke-"));
let server: ChildProcess;
let origin: string;
let output = "";

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

beforeAll(async () => {
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn("pnpm", ["start"], {
    // pnpm, Varlock and Node share a process group, so teardown can stop all three.
    detached: true,
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      DATA_DIR: join(directory, "data"),
      NODE_ENV: "production",
      ROOMFORM_LOCAL: "true",
      HOST: "127.0.0.1",
      PORT: String(port),
    } as Partial<NodeJS.ProcessEnv> as NodeJS.ProcessEnv,
  });
  server.stdout!.on("data", (chunk) => (output += chunk));
  server.stderr!.on("data", (chunk) => (output += chunk));
  const deadline = Date.now() + 25_000;
  while (server.exitCode === null && Date.now() < deadline) {
    if (await fetch(origin).catch(() => undefined)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`The production server did not start. Run the build first.\n${output}`);
}, 30_000);

afterAll(async () => {
  if (server?.pid && server.exitCode === null) {
    const exited = once(server, "exit");
    process.kill(-server.pid, "SIGTERM");
    await exited;
  }
  rmSync(directory, { recursive: true, force: true });
});

it("reports healthy", async () => {
  const response = await fetch(origin + "/api/health");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true });
});

it("rejects anonymous requests even when local mode is switched on in production", async () => {
  expect((await fetch(origin + "/api/reconstruct")).status).toBe(401);
});
