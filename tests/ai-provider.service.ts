import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { defineService } from "e2e";
import sharp from "sharp";

const apiKey = "e2e-fixture-key";
export const providerImage = { width: 48, height: 32 };

/**
 * A loopback image provider, plus the home directory whose ai.json points at it. Starting the app
 * with this HOME keeps it away from the real, paid key in the developer's own home directory.
 */
export const aiProvider = defineService({
  async *start({ signal }) {
    const png = await sharp({
      create: { ...providerImage, channels: 3, background: "#8a9a5b" },
    })
      .png()
      .toBuffer();
    const prompts: string[] = [];
    let refuseNext = false;
    const server = createServer(async (request, response) => {
      const reply = (status: number, body: unknown) =>
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(body));
      const body = new Uint8Array(await buffer(request));
      const editing = request.url === "/v1/images/edits";
      if (request.method !== "POST" || (!editing && request.url !== "/v1/images/generations"))
        return reply(404, { error: { message: "Unknown fixture endpoint" } });
      if (request.headers.authorization !== `Bearer ${apiKey}`)
        return reply(401, { error: { message: "Not the fixture key" } });
      if (editing) {
        const form = await new Response(body, {
          headers: { "content-type": request.headers["content-type"] ?? "" },
        }).formData();
        if (!form.has("image") && !form.has("image[]"))
          return reply(400, { error: { message: "An edit needs an input image" } });
        prompts.push(String(form.get("prompt")));
      } else prompts.push(JSON.parse(new TextDecoder().decode(body)).prompt);
      if (refuseNext) {
        refuseNext = false;
        return reply(429, {
          error: { message: "No credits", type: "insufficient_quota", code: "insufficient_quota" },
        });
      }
      return reply(200, { created: 1, data: [{ b64_json: png.toString("base64") }] });
    });
    server.listen({ port: 0, host: "127.0.0.1", signal });
    await once(server, "listening", { signal });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The provider has no TCP port.");

    const home = await mkdtemp(join(tmpdir(), "roomform-e2e-home-"));
    try {
      const config = join(home, ".config", "roomform");
      await mkdir(config, { recursive: true });
      await writeFile(
        join(config, "ai.json"),
        JSON.stringify({ baseURL: `http://127.0.0.1:${address.port}/v1`, apiKey }),
      );
      yield {
        home,
        prompts: () => prompts,
        refuseNextRequest: () => {
          refuseNext = true;
        },
      };
    } finally {
      server.close();
      server.closeAllConnections();
      await rm(home, { recursive: true, force: true });
    }
  },
});
