import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { minPackedPoints, packedSuffix, packPoints, type ScenePreview } from "./dense-preview";
import { aiConnection, errorMessage } from "./ai-provider.server";
import { modalConfigured, runModal } from "./modal-reconstruction.server";
import { selectAiRoomPhotos, validateAiRoomLayout } from "./ai-room-layout";
import { z } from "zod";
import type { ReconstructedScene } from "./reconstruction";
import { acquireHeavyWork } from "./heavy-work.server";
import { reconstructionInput } from "./validation";
import { reconstructionEngineAvailable, runColmap } from "./colmap-runner.server";
import { runAiRoomLayout } from "./ai-room-layout.server";
import {
  assertImageBudget,
  load,
  mutateRoom,
  ownerPrefix,
  roomById,
  roomFields,
  writeObject,
  remove,
} from "./storage.server";
import type { ReconstructionJob, RoomFields } from "./types";

const compress = promisify(gzip);

type Running = { owner: string; roomId: string; controller: AbortController };
const runtime = globalThis as typeof globalThis & { roomformReconstruction?: Map<string, Running> };
const running = (runtime.roomformReconstruction ??= new Map());

export async function reconstructionRoom(owner: string, roomId: string, includeHistory = true) {
  let room = includeHistory ? roomById(owner, roomId) : roomFields(owner, roomId);
  if (!room) throw new Response("Room not found", { status: 404 });
  if (room.reconstruction?.status === "running" && !running.has(room.reconstruction.id)) {
    const id = room.reconstruction.id;
    room = await mutateRoom(owner, roomId, ({ room: target, full }) => {
      if (target.reconstruction?.id === id && target.reconstruction.status === "running") {
        target.reconstruction.status = "failed";
        target.reconstruction.error =
          "The build was interrupted by a server restart. Build the room again to retry.";
        target.reconstruction.updatedAt = new Date().toISOString();
      }
      return includeHistory ? full() : target;
    });
  }
  return room;
}

export async function startReconstruction(owner: string, value: unknown, changeOnly = false) {
  const input = reconstructionInput.parse(value);
  const room = await reconstructionRoom(owner, input.roomId, false);
  const photos = room.assets.filter((a) => a.kind === "room");
  if (input.mode === "modal") {
    if (photos.length < 3 || photos.length > 12)
      throw new Error("Use 3–12 overlapping room photos for Modal.");
    if (!modalConfigured()) throw new Response("Modal is not configured.", { status: 503 });
  }
  if (photos.length < (input.mode === "ai-layout" ? 1 : 2))
    throw new Error(
      input.mode === "ai-layout"
        ? "Add a room photo before building an AI layout."
        : "Add at least two overlapping photos of the same room.",
    );
  if (input.mode !== "classical" && input.matches)
    throw new Error(
      "Guided photo matches apply to classical reconstruction. Choose Photo matching to use them.",
    );
  if (
    input.matches &&
    ![input.matches.aId, input.matches.bId].every((id) => photos.some((p) => p.id === id))
  )
    throw new Response("Choose matching photos from this room.", { status: 400 });
  if (running.size)
    throw new Response("A 3D room is already building. Wait for it to finish or cancel it first.", {
      status: 409,
    });
  if (input.mode === "ai-layout" && !aiConnection().apiKey)
    throw new Response("AI-assisted room builds aren’t configured on this server.", {
      status: 503,
    });
  if (input.mode === "classical" && !(await reconstructionEngineAvailable()))
    throw new Response(
      "Automatic room builds aren’t available on this server. You can still use the manual layout.",
      { status: 503 },
    );
  // Recheck after the asynchronous engine probe to prevent simultaneous starts.
  if (running.size)
    throw new Response("A 3D room is already building. Please wait.", { status: 409 });
  const id = crypto.randomUUID(),
    controller = new AbortController();
  const releaseWork = acquireHeavyWork();
  running.set(id, { owner, roomId: room.id, controller });
  const now = new Date().toISOString();
  const job: ReconstructionJob = {
    id,
    status: "running",
    mode: input.mode,
    stage: input.mode === "ai-layout" ? "Preparing room photos for AI" : "Preparing photos",
    photoIds: photos.map((p) => p.id),
    createdAt: now,
    updatedAt: now,
    result: room.reconstruction?.result,
  };
  try {
    const updated = await mutateRoom(owner, room.id, ({ room: target, full }) => {
      target.reconstruction = job;
      return changeOnly ? target : full();
    });
    void settle(owner, updated, controller, input.matches, releaseWork).catch((error) =>
      console.error("Could not settle room reconstruction", error),
    );
    return updated;
  } catch (error) {
    running.delete(id);
    releaseWork();
    throw error;
  }
}

async function settle(
  owner: string,
  room: RoomFields,
  controller: AbortController,
  matches: Parameters<typeof runColmap>[0]["matches"],
  releaseWork: () => void,
) {
  const job = room.reconstruction!;
  const deadline = AbortSignal.timeout(12 * 60_000);
  const update = (edit: (job: ReconstructionJob, target: RoomFields) => void) =>
    mutateRoom(owner, room.id, ({ room: target }) => {
      if (target.reconstruction?.id !== job.id)
        throw new Error("The room was removed or this build was replaced.");
      edit(target.reconstruction, target);
      target.reconstruction.updatedAt = new Date().toISOString();
    });
  try {
    const photos = room.assets.filter((a) => a.kind === "room");
    assertImageBudget(
      (job.mode === "ai-layout" ? selectAiRoomPhotos(photos) : photos).map((a) => a.key),
    );
    const options = {
      measurements: room.measurements,
      photos: room.assets.filter((a) => a.kind === "room"),
      matches,
      loadPhoto: load,
      signal: AbortSignal.any([controller.signal, deadline]),
      progress: async (stage: string) => {
        await update((value) => {
          value.stage = stage;
        });
      },
    };
    const output: ScenePreview & { components: number; ply?: Uint8Array } =
      job.mode === "ai-layout"
        ? await runAiRoomLayout(options)
        : job.mode === "modal"
          ? await runModal({ ...options, requestId: job.id })
          : await runColmap(options);
    const { scene, components, packed: prepared } = output;
    options.signal.throwIfAborted();
    // Pack large dense previews once, before taking the SQLite write lock.
    // Small clouds, edits and values that cannot round-trip stay in JSON.
    const packed =
      prepared === undefined &&
      scene.kind === "dense" &&
      scene.positions.length >= 3 * minPackedPoints
        ? packPoints(scene)
        : prepared;
    const pointCount = prepared
      ? output.pointCount
      : (output.pointCount ?? scene.positions.length / 3);
    const data = packed
      ? await compress(packed, { level: 2, chunkSize: 64 * 1024 })
      : JSON.stringify(scene);
    const suffix = packed ? packedSuffix : ".json";
    const resultKey = `${ownerPrefix(owner)}${room.id}/reconstruction-${job.id}${suffix}`;
    await update((value, target) => {
      options.signal.throwIfAborted();
      if (!job.photoIds.every((id) => target.assets.some((a) => a.id === id && a.kind === "room")))
        throw new Error(
          "Room photos changed during the build. Build again using the current photos.",
        );
      if (output.ply) writeObject(resultKey + ".ply", output.ply, "application/octet-stream");
      writeObject(resultKey, data, packed ? "application/gzip" : "application/json");
      if (job.result && job.result.key !== resultKey) {
        remove(job.result.key);
        if (job.result.kind === "dense") remove(job.result.key + ".ply");
      }
      value.status = "succeeded";
      value.stage = scene.kind === "ai-layout" ? "AI-estimated layout ready" : "3D preview ready";
      value.result = {
        id: job.id,
        key: resultKey,
        photoIds: job.photoIds,
        registeredIds: scene.cameras.map((c) => c.assetId),
        pointCount,
        components,
        kind: scene.kind,
        sourcePhotoIds: scene.sourcePhotoIds,
        model: scene.model,
        fixtureCount: scene.layout?.fixtures.length,
      };
    });
  } catch (error) {
    try {
      await update((value) => {
        value.status = controller.signal.aborted ? "cancelled" : "failed";
        value.stage = controller.signal.aborted ? "Build cancelled" : "Build could not finish";
        value.error = controller.signal.aborted
          ? undefined
          : deadline.aborted
            ? "The 3D build reached its time limit. Try a smaller set of overlapping photos."
            : error instanceof Error && !("cmd" in error)
              ? errorMessage(error)
              : job.mode === "ai-layout"
                ? "The AI layout could not be completed. Try again with clearer photos of the same room."
                : "The photos could not be reconstructed. Add more overlapping angles or help match photo details, then try again.";
      });
    } catch {
      /* A removed room must not be recreated by a late worker. */
    }
  } finally {
    running.delete(job.id);
    releaseWork();
  }
}

export function cancelRoomReconstruction(owner: string, roomId: string, jobId?: string) {
  for (const [id, build] of running) {
    if (build.owner === owner && build.roomId === roomId && (!jobId || id === jobId))
      build.controller.abort();
  }
}
export const aiLayoutEditInput = z.object({
  roomId: z.uuid(),
  resultId: z.uuid(),
  layout: z.unknown(),
});

/** Replace the saved AI layout with a client-edited version of the same build. */
export async function saveAiLayoutEdits(owner: string, value: unknown, changeOnly = false) {
  const input = aiLayoutEditInput.parse(value);
  const room = await reconstructionRoom(owner, input.roomId, false);
  const job = room.reconstruction;
  const result = job?.result;
  if (!result || result.id !== input.resultId || result.kind !== "ai-layout")
    throw new Response("That AI layout is no longer available. Refresh and try again.", {
      status: 409,
    });
  if (job.status === "running")
    throw new Response("Wait for the current build to finish before editing.", { status: 409 });
  if (!result.key.startsWith(`${ownerPrefix(owner)}${room.id}/`))
    throw new Response("Reconstruction not found", { status: 404 });
  const bytes = await load(result.key);
  if (!bytes) throw new Response("Reconstruction not found", { status: 404 });
  const scene: ReconstructedScene = JSON.parse(Buffer.from(bytes).toString());
  if (scene.kind !== "ai-layout" || !scene.sourcePhotoIds?.length)
    throw new Response("Rebuild the AI layout before editing it.", { status: 409 });
  let layout;
  try {
    layout = validateAiRoomLayout(input.layout, scene.sourcePhotoIds.length);
  } catch (error) {
    throw new Response(
      error instanceof Error && !(error instanceof z.ZodError)
        ? error.message
        : "Those layout edits are out of range. Keep elements inside the room and try again.",
      { status: 400 },
    );
  }
  if (
    layout.products?.some(
      (product) => !room.assets.some((a) => a.id === product.assetId && a.kind !== "room"),
    )
  )
    throw new Response("Place products from this room's references.", { status: 400 });
  const next: ReconstructedScene = { ...scene, layout };
  const data = JSON.stringify(next);
  const updated = await mutateRoom(owner, room.id, ({ room: target, full }) => {
    if (
      target.reconstruction?.result?.id !== result.id ||
      target.reconstruction.status === "running"
    )
      throw new Response("That AI layout was replaced while saving. Refresh and try again.", {
        status: 409,
      });
    writeObject(result.key, data, "application/json");
    target.reconstruction.result.fixtureCount = layout.fixtures.length;
    return changeOnly ? target : full();
  });
  return { room: updated, scene: next };
}
