import { aiConfig } from "./ai-config.server";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
vi.mock("ai", () => ({ generateImage: vi.fn() }));
import { generateImage } from "ai";
import * as storage from "./storage.server";
import { deleteDesign } from "./room-actions.server";
import { startEditGeneration, startFinalRender, startGeneration } from "./generation.server";

// A 1×1 PNG: usable as a room photo, a generated design, and a matching brush-edit mask.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRe8AAAAASUVORK5CYII=",
  "base64",
);
// 13,000 output tokens at the documented $30 per million output tokens is $0.39 per image.
const billedImage = { image: { base64: png.toString("base64") }, usage: { outputTokens: 13_000 } };

const directory = mkdtempSync(join(tmpdir(), "roomform-budget-"));
beforeAll(() => {
  vi.stubEnv("DATA_DIR", directory);
  vi.mocked(aiConfig).mockReturnValue({ openaiApiKey: "test-key" });
});
afterEach(() => {
  vi.mocked(generateImage).mockReset();
  vi.restoreAllMocks();
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

async function roomFor(owner: string) {
  const roomId = crypto.randomUUID();
  const baseId = crypto.randomUUID();
  const key = `${storage.ownerPrefix(owner)}${roomId}/photo.png`;
  await storage.save(key, png, "image/png");
  await storage.saveRooms(owner, [
    {
      id: roomId,
      name: "Room",
      type: "Living room",
      notes: "",
      style: "",
      assets: [{ id: baseId, key, name: "Photo", kind: "room" }],
      designs: [],
      createdAt: new Date().toISOString(),
    },
  ]);
  return { roomId, baseId, notes: "", style: "", assetIds: [] as string[] };
}
async function settled(owner: string, started: Promise<{ jobId: string }>) {
  const { jobId } = await started;
  await vi.waitFor(() => expect(storage.getJob(owner, jobId)?.status).not.toBe("running"));
  return storage.getJob(owner, jobId)?.status;
}

it("refuses paid work at the daily cap, even after the designs are deleted, until spend ages out", async () => {
  vi.stubEnv("GENERATION_DAILY_CAP_USD", "0.5");
  vi.mocked(generateImage).mockResolvedValue(billedImage as never);
  const owner = "budget-owner";
  const input = await roomFor(owner);
  expect(await settled(owner, startGeneration(owner, input))).toBe("succeeded");
  // Admitted at $0.39 of $0.50; afterwards the user has spent $0.78.
  expect(await settled(owner, startGeneration(owner, input))).toBe("succeeded");
  for (const design of (await storage.rooms(owner))[0].designs)
    await deleteDesign(owner, input.roomId, design.id);
  expect((await storage.rooms(owner))[0].designs).toEqual([]);
  await expect(startGeneration(owner, input)).rejects.toMatchObject({ status: 429 });
  expect(generateImage).toHaveBeenCalledTimes(2);
  // Each user has their own budget, and the refusal leaves the server free for other work.
  const other = "budget-other-owner";
  expect(await settled(other, startGeneration(other, await roomFor(other)))).toBe("succeeded");
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000 + 60_000;
  vi.spyOn(Date, "now").mockReturnValue(tomorrow);
  expect(await settled(owner, startGeneration(owner, input))).toBe("succeeded");
});

// Completed provider calls are billed even when a later variation fails the job.
it("counts images from a failed multi-image job", async () => {
  vi.stubEnv("GENERATION_DAILY_CAP_USD", "0.3");
  vi.mocked(generateImage)
    .mockResolvedValueOnce(billedImage as never)
    .mockRejectedValueOnce(new Error("Provider failed"));
  const owner = "budget-failed-job";
  const input = await roomFor(owner);
  expect(await settled(owner, startGeneration(owner, { ...input, count: 2 }))).toBe("failed");
  expect((await storage.rooms(owner))[0].designs).toEqual([]);
  await expect(startGeneration(owner, input)).rejects.toMatchObject({ status: 429 });
});

it("counts brush edits and applies the cap to brush edits and final renders", async () => {
  vi.stubEnv("GENERATION_DAILY_CAP_USD", "0.5");
  vi.mocked(generateImage).mockResolvedValue(billedImage as never);
  const owner = "budget-edits";
  const input = await roomFor(owner);
  expect(await settled(owner, startGeneration(owner, input))).toBe("succeeded");
  const designId = (await storage.rooms(owner))[0].designs[0].id;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      data: [{ b64_json: png.toString("base64") }],
      usage: { output_tokens: 13_000 },
    }),
  );
  const edit = {
    roomId: input.roomId,
    designId,
    prompt: "Swap the rug",
    mask: new Uint8Array(png),
  };
  // Admitted at $0.39 of $0.50; afterwards the user has spent $0.78.
  expect(await settled(owner, startEditGeneration(owner, edit))).toBe("succeeded");
  await expect(startEditGeneration(owner, edit)).rejects.toMatchObject({ status: 429 });
  await expect(startFinalRender(owner, { roomId: input.roomId, designId })).rejects.toMatchObject({
    status: 429,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(generateImage).toHaveBeenCalledTimes(1);
});
