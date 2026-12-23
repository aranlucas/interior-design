import { expect, it, vi } from "vitest";
import { RemoteError } from "modal";
import { unpackPoints } from "./dense-preview";
import { densePreview, runModal } from "./modal-reconstruction.server";

const { cancel, get, spawn } = vi.hoisted(() => {
  const cancel = vi.fn(async () => {});
  const get = vi.fn(() => new Promise<never>(() => {}));
  const spawn = vi.fn(async () => ({ cancel, get, functionCallId: "fc-test" }));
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
  const { scene, packed } = densePreview({ ply, cameras, components: 1 }, ids);
  if (packed) throw new Error("A single vertex should stay in JSON");
  expect(scene.positions).toEqual([1, -2, 0.5]);
  expect(scene.colors).toEqual([255, 128, 0]);
  expect(scene.cameras.map((c) => c.assetId)).toEqual(["first", "third", "fourth"]);
});

function cloud(lastX: number) {
  const header = ply.subarray(0, -15).toString().replace("vertex 1", "vertex 1024");
  // Model a view into a larger transport buffer. The final vertex is blue.
  const data = Buffer.alloc(17 + header.length + 1024 * 15).subarray(17);
  data.write(header);
  data.fill(ply.subarray(-15), header.length);
  data.writeFloatLE(lastX, data.length - 15);
  data.set([0, 0, 255], data.length - 3);
  return { ply: data, cameras, components: 1 };
}

it("preserves the first and last PLY samples, rounded positions and aligned photos in a packed preview", () => {
  const input = cloud(-3.14159265);
  const original = Buffer.from(input.ply);
  const { packed, ply: download } = densePreview(input, ids);
  if (!packed) throw new Error("Expected a packed preview");
  const scene = unpackPoints(packed);
  expect(scene.positions).toHaveLength(3072);
  expect(scene.positions.slice(0, 3)).toEqual([1, -2, 0.5]);
  expect(scene.colors.slice(0, 3)).toEqual([255, 128, 0]);
  expect(scene.positions.slice(-3)).toEqual([-3.14159, -2, 0.5]);
  expect(scene.colors.slice(-3)).toEqual([0, 0, 255]);
  expect(scene.cameras.map((c) => c.assetId)).toEqual(["first", "third", "fourth"]);
  expect(download).toEqual(original);
});

it("keeps the whole cloud in JSON when the final vertex exceeds the packed range", () => {
  const { scene, packed } = densePreview(cloud(22000), ids);
  if (packed) throw new Error("Out-of-range positions should stay in JSON");
  expect(scene.positions).toHaveLength(3072);
  expect(scene.positions.slice(0, 3)).toEqual([1, -2, 0.5]);
  expect(scene.positions.slice(-3)).toEqual([22000, -2, 0.5]);
  expect(scene.colors.slice(-3)).toEqual([0, 0, 255]);
});

it("rejects a non-finite vertex instead of publishing a partial preview", () => {
  expect(() => densePreview(cloud(NaN), ids)).toThrow("Invalid point position");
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
    requestId: "build-1",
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

it.each([
  {
    failure: "the photos do not align",
    error: new RemoteError("Remote error: ValueError('Could not align the photos. Try again.')"),
    logged: { cause: "alignment", type: "ValueError" },
  },
  {
    failure: "the worker crashes",
    error: new RemoteError(
      "Remote error: RuntimeError('https://photos.test/a.jpeg token=secret owner@example.test')",
    ),
    logged: { cause: "worker", type: "RuntimeError" },
  },
  {
    failure: "the worker reports an unfamiliar format",
    error: new RemoteError("token=secret RuntimeError('x')"),
    logged: { cause: "worker", type: "RemoteError" },
  },
])("logs a traceable cause without private details when $failure", async ({ error, logged }) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    get.mockRejectedValueOnce(error);
    await expect(build()).rejects.toThrow();
    expect(log).toHaveBeenCalledTimes(1);
    const [message, details] = log.mock.calls[0];
    expect(message).toBe("Modal reconstruction failed");
    // Exact fields, so a raw message, photo or identity cannot slip into the log.
    expect(JSON.parse(details)).toEqual({
      requestId: "build-1",
      callId: "fc-test",
      stage: "worker",
      ...logged,
    });
  } finally {
    log.mockRestore();
  }
});

it("shows that a failure to submit never reached the worker, without blaming the photos", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    spawn.mockRejectedValueOnce(new Error("private details"));
    await expect(build()).rejects.toThrow(/^Modal could not finish the build/);
    expect(JSON.parse(log.mock.calls[0][1])).toEqual({
      requestId: "build-1",
      stage: "submit",
      cause: "unknown",
      type: "Error",
    });
  } finally {
    log.mockRestore();
  }
});

it("keeps unknown worker details out of the user-facing error", async () => {
  get.mockRejectedValueOnce(new RemoteError("Remote error: RuntimeError('private details')"));
  await expect(build()).rejects.toMatchObject({
    message: expect.not.stringContaining("private details"),
  });
});
