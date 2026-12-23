import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { save } from "./storage.server";
import { sceneResponse } from "./scene-response.server";
import { packPoints, unpackPoints } from "./dense-preview";
import type { ReconstructedScene } from "./reconstruction";
import type { ReconstructionResult } from "./types";

const folder = mkdtempSync(join(tmpdir(), "roomform-scenes-"));
const result: ReconstructionResult = {
  id: "scene",
  key: "scene.points-v1.gz",
  kind: "dense",
  components: 1,
  photoIds: [],
  registeredIds: [],
  pointCount: 1,
};
// Independent v1 fixture. A negative coordinate and two different high
// bytes catch lost sign extension, swapped byte order and misaligned RGB.
const point = Buffer.concat([
  Buffer.from('{"count":1,"metadata":{"version":1,"kind":"dense","cameras":[]}}\n'),
  Buffer.from([255, 0, 0, 255, 1, 0, 255, 0, 1, 255, 0, 0, 255, 7, 128]),
]);
const expected: ReconstructedScene = {
  version: 1,
  kind: "dense",
  cameras: [],
  positions: [-0.00001, 0.00256, 0.65536],
  colors: [255, 7, 128],
};
const encoded = gzipSync(point);
const request = (encoding: string) =>
  new Request("https://studio.test/api/reconstruct?resultId=scene", {
    headers: { "Accept-Encoding": encoding },
  });

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", folder);
  await save(result.key, encoded, "application/gzip");
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

it("encodes a signed point in the format supported by the previous reader", () => {
  const bytes = packPoints(expected)!;
  expect(unpackPoints(bytes)).toEqual(expected);
  expect(Buffer.from(bytes.subarray(bytes.indexOf(10) + 1))).toEqual(
    point.subarray(point.indexOf(10) + 1),
  );
});

it("keeps coordinates and colors in JSON when packing would round or wrap them", () => {
  expect(packPoints({ ...expected, positions: [0.123456, 1, 2] })).toBeUndefined();
  expect(packPoints({ ...expected, positions: [0, 1, 22000] })).toBeUndefined();
  expect(packPoints({ ...expected, colors: [255, 256, 0] })).toBeUndefined();
});

it("serves a stored preview directly for gzip and supports identity without losing signed coordinates", async () => {
  const response = await sceneResponse(request("br, gzip"), result, "points-v1");
  expect(response.headers.get("Content-Type")).toBe("application/vnd.roomform.points-v1");
  expect(response.headers.get("Content-Encoding")).toBe("gzip");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Vary")).toContain("Accept-Encoding");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(encoded);
  const identity = await sceneResponse(request("gzip;q=0"), result, "points-v1");
  expect(identity.headers.has("Content-Encoding")).toBe(false);
  expect(unpackPoints(new Uint8Array(await identity.arrayBuffer()))).toEqual(expected);
});

it("keeps old clients, JSON scenes and original PLY downloads compatible", async () => {
  const oldClient = await sceneResponse(request("identity"), result, null);
  expect(await oldClient.json()).toEqual(expected);
  const legacy = { ...result, key: "scene.json" };
  await save(legacy.key, JSON.stringify(expected), "application/json");
  const newClient = await sceneResponse(request("gzip"), legacy, "points-v1");
  expect(newClient.headers.get("Content-Type")).toBe("application/json");
  expect(await newClient.json()).toEqual(expected);
  const original = Buffer.from("ply\noriginal\0\xff", "latin1");
  await save(result.key + ".ply", original, "application/octet-stream");
  const download = await sceneResponse(request("gzip"), result, "ply");
  expect(download.headers.get("Content-Disposition")).toContain("room.ply");
  expect(Buffer.from(await download.arrayBuffer())).toEqual(original);
});

it("rejects incomplete previews instead of inventing the last color", () => {
  expect(() => unpackPoints(point.subarray(0, -1))).toThrow("Invalid point cloud data");
});
