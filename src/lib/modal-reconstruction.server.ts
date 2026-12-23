import { ENV } from "varlock/env";
import { ModalClient, RemoteError } from "modal";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  minPackedPoints,
  packCoordinates,
  pointLimit,
  pointScale,
  type SceneMetadata,
  type ScenePreview,
  type WriteCoordinate,
} from "./dense-preview";
import type { runColmap } from "./colmap-runner.server";

export function modalConfigured() {
  return (
    !!(ENV.MODAL_TOKEN_ID && ENV.MODAL_TOKEN_SECRET) ||
    (ENV.ROOMFORM_LOCAL === true &&
      ENV.NODE_ENV !== "production" &&
      existsSync(join(homedir(), ".modal.toml")))
  );
}

const camera = z.object({
  index: z.int().nonnegative(),
  position: z.tuple([z.number(), z.number(), z.number()]),
  rotation: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  width: z.int().positive(),
  height: z.int().positive(),
  fx: z.number().positive(),
  fy: z.number().positive(),
  cx: z.number(),
  cy: z.number(),
});

// The pinned PyCOLMAP exporter writes packed little-endian XYZ floats followed by RGB bytes.
export function densePreview(
  value: unknown,
  ids: string[],
): ScenePreview & { components: number; ply: Uint8Array; pointCount: number } {
  const { ply, cameras, components } = z
    .object({
      ply: z.instanceof(Uint8Array),
      cameras: z.array(camera).min(3).max(ids.length),
      components: z.int().positive(),
    })
    .parse(value);
  const bytes = Buffer.from(ply.buffer, ply.byteOffset, ply.byteLength);
  const header =
    /^ply\nformat binary_little_endian 1\.0\nelement vertex (\d+)\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n/.exec(
      bytes.toString("ascii", 0, 256),
    );
  const pointCount = Number(header?.[1]);
  if (!header || !pointCount || header[0].length + pointCount * 15 !== bytes.length)
    throw new Error("Invalid point cloud");
  if (
    new Set(cameras.map((c) => c.index)).size !== cameras.length ||
    cameras.some((c) => c.index >= ids.length)
  )
    throw new Error("Invalid photo indices");
  const scene: SceneMetadata = {
    version: 1,
    kind: "dense",
    cameras: cameras
      .sort((a, b) => a.index - b.index)
      .map(({ index, ...pose }) => ({ ...pose, assetId: ids[index] })),
  };
  const count = Math.min(pointCount, pointLimit);
  const start = header[0].length;
  const view = new DataView(ply.buffer, ply.byteOffset, ply.byteLength);
  function sample(write: WriteCoordinate) {
    for (let i = 0; i < count; i++) {
      const offset = start + Math.floor((i * pointCount) / count) * 15;
      for (let axis = 0; axis < 3; axis++) {
        const x = view.getFloat32(offset + axis * 4, true);
        if (!Number.isFinite(x)) throw new Error("Invalid point position");
        if (!write(i * 3 + axis, Math.round(x * pointScale), bytes[offset + 12 + axis]))
          return false;
      }
    }
    return true;
  }
  if (count >= minPackedPoints) {
    const packed = packCoordinates(scene, count, sample);
    if (packed) return { scene, packed, components, ply, pointCount };
  }
  // Small clouds and coordinates outside the packed range still use JSON.
  // Resample the original bytes on overflow so no earlier points are lost.
  const positions = Array<number>(count * 3),
    colors = Array<number>(count * 3);
  sample((i, x, c) => {
    positions[i] = x / pointScale;
    colors[i] = c;
    return true;
  });
  return { scene: { ...scene, positions, colors }, packed: null, components, ply, pointCount };
}

// The fixed messages that scripts/gpu/dense.py raises, and the only worker text we act on.
const workerCauses = [
  ["Could not align the photos.", "alignment"],
  ["Dense reconstruction needs at least three aligned views.", "alignment"],
  ["No consistent depth estimates across the photos.", "depth"],
  ["Invalid photo batch", "invalid-input"],
  ["Invalid image type", "invalid-input"],
] as const;

/**
 * Names a failure without its message: remote exceptions can contain private server details.
 * Modal reports a worker exception as "Remote error: RuntimeError('…')"; only the type is kept.
 */
function describeFailure(error: unknown) {
  const type = error instanceof Error ? error.name : "UnknownError";
  if (!(error instanceof RemoteError)) return { cause: "unknown", type };
  const known = workerCauses.find(([message]) => error.message.includes(message));
  return {
    cause: known?.[1] ?? "worker",
    type: /^Remote error: ([A-Za-z_]\w{0,79})\(/.exec(error.message)?.[1] ?? type,
  };
}

export async function runModal({
  requestId,
  photos,
  loadPhoto,
  progress,
  signal,
}: Parameters<typeof runColmap>[0] & { requestId: string }) {
  const inputs: [string, Uint8Array][] = [];
  for (const photo of photos) {
    signal.throwIfAborted();
    const data = await loadPhoto(photo.key);
    if (!data) throw new Error("A room photo is missing. Upload it again.");
    inputs.push([photo.key.slice(photo.key.lastIndexOf(".")), data]);
  }
  await progress("Sending room photos to Modal");
  const client = new ModalClient({
    tokenId: ENV.MODAL_TOKEN_ID || undefined,
    tokenSecret: ENV.MODAL_TOKEN_SECRET || undefined,
  });
  let stage = "connect";
  let callId: string | undefined;
  try {
    const worker = await client.functions.fromName("roomform-dense", "reconstruct");
    signal.throwIfAborted();
    stage = "submit";
    const call = await worker.spawn([inputs]);
    callId = call.functionCallId;
    stage = "worker";
    let onAbort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
    });
    try {
      signal.throwIfAborted();
      await progress("Aligning photos and estimating depth on Modal");
      signal.throwIfAborted();
      signal.addEventListener("abort", onAbort, { once: true });
      const value = await Promise.race([call.get({ timeoutMs: 11 * 60_000 }), aborted]);
      signal.throwIfAborted();
      stage = "preview";
      await progress("Preparing the dense 3D preview");
      return densePreview(
        value,
        photos.map((p) => p.id),
      );
    } catch (error) {
      await call.cancel({ terminateContainers: true }).catch(() => {});
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } catch (error) {
    const { cause, type } = describeFailure(error);
    // One line per failure. callId finds the run, with its full error, in the Modal dashboard.
    console.error(
      "Modal reconstruction failed",
      JSON.stringify({ requestId, callId, stage, cause, type }),
    );
    // Give capture advice only when the worker named that cause.
    if (cause === "alignment")
      throw new Error(
        "Modal could not align at least three photos. Try views taken a step apart, keeping the same details visible in each. If you can’t take more photos, use AI-assisted layout.",
      );
    if (cause === "depth")
      throw new Error(
        "The photos aligned, but Modal could not estimate depth. Move sideways between shots while keeping the same details in view.",
      );
    throw new Error("Modal could not finish the build. Try again or contact the server operator.");
  } finally {
    client.close();
  }
}
