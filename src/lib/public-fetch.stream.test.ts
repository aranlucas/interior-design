import { expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
const state = vi.hoisted(() => ({ mode: "" }));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
vi.mock("node:https", () => ({
  request: (_u: unknown, _o: unknown, done: (r: unknown) => void) => {
    const req = Object.assign(new EventEmitter(), {
      end() {
        queueMicrotask(() => {
          if (state.mode === "connect")
            return req.emit(
              "error",
              Object.assign(new Error("connect ECONNREFUSED 93.184.216.34:443"), {
                code: "ECONNREFUSED",
              }),
            );
          const body = Readable.from(
            (async function* () {
              yield Buffer.from("x");
              throw Object.assign(
                new Error(
                  state.mode === "timeout" ? "The operation was aborted due to timeout" : "aborted",
                ),
                { code: "ECONNRESET" },
              );
            })(),
          );
          done(Object.assign(body, { statusCode: 200, headers: { "content-type": "image/png" } }));
        });
      },
    });
    return req;
  },
}));
import { fetchPublic } from "./public-fetch.server";
it.each(["connect", "reset", "timeout"])("explains %s", async (mode) => {
  state.mode = mode;
  await expect(fetchPublic("https://shop.example/a.png", 1000)).rejects.toThrow(
    "This website could not be reached",
  );
});
