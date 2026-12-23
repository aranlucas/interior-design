import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { compressStudioResponse, storedResponse } from "./http.server";

it.each([27, 150_013])(
  "preserves exactly the requested %i media bytes and private cache policy",
  async (size) => {
    // The view excludes both ends of the backing buffer. An uneven size
    // also catches dropped or repeated bytes in the final part of a large file.
    const data = Buffer.alloc(size + 11);
    for (let i = 0; i < data.length; i++) data[i] = i % 251;
    const photo = data.subarray(7, 7 + size);
    const response = storedResponse(photo, {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    expect(response.headers.get("Content-Length")).toBe(String(size));
    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect(response.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(Buffer.from(await response.arrayBuffer()).equals(photo)).toBe(true);
  },
);

it("keeps independent downloads moving while another reader stalls and cancels", async () => {
  const stalled = storedResponse(Buffer.alloc(3_000_000, 0xff), {}).body!.getReader();
  await stalled.read();
  const files = [Buffer.alloc(2_250_011, 0x11), Buffer.alloc(2_301_022, 0x22)];
  try {
    await Promise.all(
      files.map(async (file) => {
        const response = storedResponse(file, {});
        expect(Buffer.from(await response.arrayBuffer()).equals(file)).toBe(true);
      }),
    );
  } finally {
    await stalled.cancel();
  }
  const following = storedResponse(Buffer.alloc(180_000, 0x33), {});
  expect((await following.arrayBuffer()).byteLength).toBe(180_000);
});

it.each([
  ["/rooms/office", "text/html; charset=utf-8"],
  ["/_serverFn/room", "application/json"],
  ["/api/rooms", "application/json"],
  ["/api/generate", "application/json"],
  ["/api/reconstruct?roomId=office&resultId=model", "application/json"],
])("streams lossless gzip for %s without changing privacy headers", async (path, type) => {
  const request = new Request(`https://roomform.test${path}`, {
    headers: { "Accept-Encoding": "gzip, deflate, br" },
  });
  const original = "Fönster · 窓";
  const response = compressStudioResponse(
    request,
    new Response(original, {
      headers: {
        "Content-Type": type,
        "Content-Length": String(Buffer.byteLength(original)),
        "Cache-Control": "private, no-store",
        Vary: "Origin",
      },
    }),
  );
  expect(response.headers.get("Content-Encoding")).toBe("gzip");
  expect(response.headers.has("Content-Length")).toBe(false);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Vary")).toContain("Origin");
  expect(response.headers.get("Vary")).toContain("Accept-Encoding");
  expect(gunzipSync(await response.arrayBuffer()).toString()).toBe(original);
});

it.each([
  "/api/media?key=guide-layout.json",
  "/api/reconstruct?roomId=office&statusOnly=1",
  "/api/generate?statusOnly=1",
  "/api/auth/get-session",
])("keeps %s outside studio compression", async (path) => {
  const request = new Request(`https://roomform.test${path}`, {
    headers: { "Accept-Encoding": "gzip" },
  });
  const response = compressStudioResponse(request, Response.json({ value: "unchanged" }));
  expect(response.headers.has("Content-Encoding")).toBe(false);
  expect(await response.json()).toEqual({ value: "unchanged" });
});

it("does not encode a page for a client that rejected gzip", async () => {
  const request = new Request("https://roomform.test/rooms/office", {
    headers: { "Accept-Encoding": "br, gzip;q=0" },
  });
  const response = compressStudioResponse(
    request,
    new Response("Room", {
      headers: { "Content-Type": "text/html" },
    }),
  );
  expect(response.headers.has("Content-Encoding")).toBe(false);
  expect(await response.text()).toBe("Room");
});
