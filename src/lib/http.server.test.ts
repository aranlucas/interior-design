import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { compressStudioResponse } from "./http.server";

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
