import { expect, it, vi } from "vitest";
import { RemoteError } from "modal";
import { densePreview, runModal } from "./modal-reconstruction.server";

const { cancel, get, spawn } = vi.hoisted(() => {
  const cancel = vi.fn(async () => {});
  const get = vi.fn(() => new Promise<never>(() => {}));
  const spawn = vi.fn(async () => ({ cancel, get }));
  return { cancel, get, spawn };
});
vi.mock("modal", async (importOriginal) => ({
  RemoteError: (await importOriginal<typeof import("modal")>()).RemoteError,
  ModalClient: class {
    functions = { fromName: async () => ({ spawn }) };
    close() {}
  },
}));

// Known binary fixture: XYZ (1, -2, 0.5) followed by a single orange RGB sample.
const ply = Buffer.concat([
  Buffer.from(`ply
format binary_little_endian 1.0
element vertex 1
property float x
property float y
property float z
property uchar red
property uchar green
property uchar blue
end_header
`),
  Buffer.from("0000803f000000c00000003fff8000", "hex"),
]);
const cameras = [3, 0, 2].map((index) => ({
  index,
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  width: 800,
  height: 600,
  fx: 500,
  fy: 500,
  cx: 400,
  cy: 300,
}));
const ids = ["first", "unaligned", "third", "fourth"];
it("reads XYZ and RGB without losing the original photo IDs when a view fails to align", () => {
  const { scene } = densePreview({ ply, cameras, components: 1 }, ids);
  expect(scene.positions).toEqual([1, -2, 0.5]);
  expect(scene.colors).toEqual([255, 128, 0]);
  expect(scene.cameras.map((c) => c.assetId)).toEqual(["first", "third", "fourth"]);
});
it("rejects truncated downloads and cameras outside the source batch", () => {
  expect(() => densePreview({ ply: ply.subarray(0, -1), cameras, components: 1 }, ids)).toThrow(
    "Invalid point cloud",
  );
  expect(() => densePreview({ ply, cameras, components: 1 }, ids.slice(0, 3))).toThrow(
    "Invalid photo indices",
  );
});
function build(signal = new AbortController().signal) {
  return runModal({
    photos: ids.map((id) => ({ id, name: id, key: id + ".jpeg", kind: "room" })),
    signal,
    loadPhoto: async () => new Uint8Array([1]),
    progress: async () => {},
  });
}

it("cancels the remote GPU call even when its result has not arrived", async () => {
  const controller = new AbortController();
  const pending = build(controller.signal);
  await vi.waitFor(() => expect(get).toHaveBeenCalled());
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(cancel).toHaveBeenCalledWith({ terminateContainers: true });
});

it.each([
  [
    "Could not align the photos. Try closer overlapping angles.",
    /could not align at least three photos/i,
  ],
  [
    "Dense reconstruction needs at least three aligned views.",
    /could not align at least three photos/i,
  ],
  ["No consistent depth estimates across the photos.", /could not estimate depth/i],
])("gives capture advice for the worker failure %s", async (message, advice) => {
  get.mockRejectedValueOnce(new RemoteError(`Remote error: ValueError('${message}')`));
  await expect(build()).rejects.toThrow(advice);
});

it("keeps unknown worker details out of the user-facing error", async () => {
  get.mockRejectedValueOnce(new RemoteError("Remote error: RuntimeError('private details')"));
  await expect(build()).rejects.toMatchObject({
    message: expect.not.stringContaining("private details"),
  });
});
