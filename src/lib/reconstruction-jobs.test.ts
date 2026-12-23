import { aiConfig } from "./ai-config.server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
vi.mock("./colmap-runner.server", () => ({
  reconstructionEngineAvailable: vi.fn(async () => true),
  runColmap: vi.fn(),
}));
vi.mock("./ai-room-layout.server", () => ({ runAiRoomLayout: vi.fn() }));
vi.mock("./modal-reconstruction.server", () => ({
  modalConfigured: () => true,
  runModal: vi.fn(),
}));
import { sceneResponse } from "./scene-response.server";
import { packPoints } from "./dense-preview";
import { runModal } from "./modal-reconstruction.server";
import { runColmap } from "./colmap-runner.server";
import { runAiRoomLayout } from "./ai-room-layout.server";
import { exampleAiRoomLayout } from "./ai-room-layout.fixture";
import {
  reconstructionRoom,
  startReconstruction,
  cancelRoomReconstruction,
} from "./reconstruction.server";
import { db, rooms, save, saveRooms, load, mutateRoom } from "./storage.server";
import type { ReconstructedScene } from "./reconstruction";
const directory = mkdtempSync(join(tmpdir(), "roomform-reconstruction-jobs-"));
beforeAll(() => {
  process.env.DATA_DIR = directory;
  vi.mocked(aiConfig).mockReturnValue(undefined);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));
async function fixture(owner: string, photoCount = 2) {
  const id = crypto.randomUUID();
  const photoIds = Array.from({ length: photoCount }, () => crypto.randomUUID());
  const room = {
    id,
    name: "Room",
    type: "Living",
    notes: "Keep my floor",
    style: "Japandi",
    assets: photoIds.map((id) => ({ id, name: id, key: `${id}.jpeg`, kind: "room" as const })),
    designs: [],
    createdAt: new Date().toISOString(),
  };
  for (const asset of room.assets) await save(asset.key, new Uint8Array([1]), "image/jpeg");
  await saveRooms(owner, [room]);
  const scene: ReconstructedScene = {
    version: 1,
    kind: "sparse",
    positions: [0, 0, 0],
    colors: [255, 0, 0],
    cameras: photoIds.map((assetId) => ({
      assetId,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      width: 800,
      height: 600,
      fx: 500,
      fy: 500,
      cx: 400,
      cy: 300,
    })),
  };
  return { room, scene };
}
it("builds without an AI key, saves results after POST, rejects concurrent builds, and preserves room edits", async () => {
  const owner = "reconstruction-success";
  const { room, scene } = await fixture(owner);
  let complete!: (value: { scene: ReconstructedScene; components: number }) => void;
  vi.mocked(runColmap).mockImplementationOnce(async ({ progress }) => {
    await progress("Matching photo angles");
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  const started = await startReconstruction(owner, { roomId: room.id });
  expect(started.reconstruction?.status).toBe("running");
  await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
  await expect(startReconstruction(owner, { roomId: room.id })).rejects.toMatchObject({
    status: 409,
  });
  await expect(reconstructionRoom("someone-else", room.id)).rejects.toMatchObject({ status: 404 });
  await mutateRoom(owner, room.id, ({ room: target }) => {
    target.notes = "Edited during build";
  });
  complete({ scene, components: 1 });
  await vi.waitFor(async () =>
    expect((await rooms(owner))[0].reconstruction?.status).toBe("succeeded"),
  );
  const result = (await rooms(owner))[0];
  expect(result.notes).toBe("Edited during build");
  expect(result.designs).toEqual([]);
  expect(await load(result.reconstruction!.result!.key)).not.toBeNull();
  vi.mocked(runColmap).mockRejectedValueOnce(new Error("Need more overlap"));
  await startReconstruction(owner, { roomId: room.id });
  await vi.waitFor(async () =>
    expect((await rooms(owner))[0].reconstruction?.status).toBe("failed"),
  );
  expect((await rooms(owner))[0].reconstruction?.result).toEqual(result.reconstruction?.result);
  expect(await load(result.reconstruction!.result!.key)).not.toBeNull();
});
it("replaces the dense download and preview together only when the room save succeeds", async () => {
  const owner = "dense-replacement";
  const { room, scene } = await fixture(owner, 3);
  const dense = { ...scene, kind: "dense" as const };
  const ply = new Uint8Array([112, 108, 121]);
  const build = async (status: "succeeded" | "failed") => {
    vi.mocked(runModal).mockResolvedValueOnce({
      scene: dense,
      components: 1,
      ply,
      pointCount: 540000,
    });
    await startReconstruction(owner, { roomId: room.id, mode: "modal" });
    return vi.waitFor(async () => {
      const job = (await rooms(owner))[0].reconstruction!;
      expect(job.status).toBe(status);
      return job.result!;
    });
  };
  const first = await build("succeeded");
  expect(first.pointCount).toBe(540000);
  const objectCount = () => db().prepare("SELECT count(*) AS total FROM objects").get()?.total;
  const before = objectCount();
  db().exec(`CREATE TEMP TRIGGER fail_publish BEFORE UPDATE ON studio_rooms
    WHEN json_extract(NEW.data, '$.reconstruction.status') = 'succeeded'
    BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END`);
  try {
    expect(await build("failed")).toEqual(first);
    expect(objectCount()).toBe(before);
    expect(await load(first.key + ".ply")).toEqual(ply);
    expect(JSON.parse(new TextDecoder().decode((await load(first.key))!))).toEqual(dense);
  } finally {
    db().exec("DROP TRIGGER fail_publish");
  }
  const next = await build("succeeded");
  expect(await load(next.key + ".ply")).toEqual(ply);
  expect(await load(first.key)).toBeNull();
  expect(await load(first.key + ".ply")).toBeNull();
});
it.each(["materialized", "prepacked"])(
  "publishes a %s dense preview in gzip while retaining the original PLY and JSON views",
  async (format) => {
    const owner = "dense-readback-" + format;
    const { room, scene } = await fixture(owner, 3);
    const dense: ReconstructedScene = {
      ...scene,
      kind: "dense",
      positions: Array.from({ length: 6_000 }, (_, i) => (i - 3_000) / 100_000),
      colors: Array.from({ length: 6_000 }, (_, i) => i % 256),
    };
    const ply = new Uint8Array([112, 108, 121, 10, 1, 2, 3]);
    const output = {
      components: 1,
      ply,
      pointCount: 300_000,
    };
    vi.mocked(runModal).mockResolvedValueOnce(
      format === "prepacked"
        ? {
            ...output,
            scene: { version: 1, kind: "dense", cameras: scene.cameras },
            packed: packPoints(dense)!,
          }
        : { ...output, scene: dense },
    );
    await startReconstruction(owner, { roomId: room.id, mode: "modal" });
    const result = await vi.waitFor(async () => {
      const job = (await rooms(owner))[0].reconstruction!;
      expect(job.status).toBe("succeeded");
      return job.result!;
    });
    expect(result.pointCount).toBe(300_000);
    expect(result.registeredIds).toEqual(room.assets.map((photo) => photo.id));
    const request = new Request("https://studio.test/api/reconstruct", {
      headers: { "Accept-Encoding": "gzip" },
    });
    const preview = await sceneResponse(request, result, "points-v1");
    expect(preview.headers.get("Content-Encoding")).toBe("gzip");
    expect(new Uint8Array(await preview.arrayBuffer())).toEqual(await load(result.key));
    expect(await (await sceneResponse(request, result, null)).json()).toEqual(dense);
    expect(
      new Uint8Array(await (await sceneResponse(request, result, "ply")).arrayBuffer()),
    ).toEqual(ply);
  },
);

it("cancels only the owner's build and recovers interrupted saved jobs", async () => {
  const owner = "reconstruction-cancel";
  const { room } = await fixture(owner);
  vi.mocked(runColmap).mockImplementationOnce(
    ({ signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
  const started = await startReconstruction(owner, { roomId: room.id });
  cancelRoomReconstruction("other", room.id, started.reconstruction!.id);
  expect((await rooms(owner))[0].reconstruction?.status).toBe("running");
  cancelRoomReconstruction(owner, room.id, started.reconstruction!.id);
  await vi.waitFor(async () =>
    expect((await rooms(owner))[0].reconstruction?.status).toBe("cancelled"),
  );
  await mutateRoom(owner, room.id, ({ room: target }) => {
    target.reconstruction = { ...started.reconstruction!, id: crypto.randomUUID() };
  });
  expect((await reconstructionRoom(owner, room.id)).reconstruction?.error).toContain("restart");
});
it("runs AI only when requested, stores its provenance, and preserves the last result after a failed rebuild", async () => {
  const owner = "ai-layout-success";
  const { room } = await fixture(owner);
  await expect(
    startReconstruction(owner, { roomId: room.id, mode: "ai-layout" }),
  ).rejects.toMatchObject({ status: 503 });
  vi.mocked(aiConfig).mockReturnValue({ openaiApiKey: "test" });
  const scene: ReconstructedScene = {
    version: 1,
    kind: "ai-layout",
    positions: [],
    colors: [],
    cameras: [],
    layout: exampleAiRoomLayout(),
    sourcePhotoIds: room.assets.map((a) => a.id),
    model: "gpt-6.1-sol",
  };
  vi.mocked(runAiRoomLayout).mockResolvedValueOnce({ scene, components: 1 });
  await startReconstruction(owner, { roomId: room.id, mode: "ai-layout" });
  await vi.waitFor(async () =>
    expect((await rooms(owner))[0].reconstruction?.status).toBe("succeeded"),
  );
  const result = (await rooms(owner))[0].reconstruction!.result!;
  expect(result).toMatchObject({
    kind: "ai-layout",
    fixtureCount: 1,
    registeredIds: [],
    pointCount: 0,
    model: "gpt-6.1-sol",
  });
  vi.mocked(runAiRoomLayout).mockRejectedValueOnce(new Error("Could not estimate room"));
  await startReconstruction(owner, { roomId: room.id, mode: "ai-layout" });
  await vi.waitFor(async () =>
    expect((await rooms(owner))[0].reconstruction?.status).toBe("failed"),
  );
  expect((await rooms(owner))[0].reconstruction?.result).toEqual(result);
  expect(await load(result.key)).not.toBeNull();
  vi.mocked(aiConfig).mockReturnValue(undefined);
});
