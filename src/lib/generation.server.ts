import { forEachInOrder } from "./for-each-in-order";
import { ENV } from "varlock/env";
import { aiConnection, aiProvider, requestModel } from "./ai-provider.server";
import { generateImage } from "ai";
import {
  assertImageBudget,
  createJob,
  finishJob,
  roomFields,
  designById,
  mutateRoom,
  claimGeneration,
  releaseGeneration,
  load,
  save,
  writeObject,
  ownerPrefix,
  recordUsage,
  remove,
  spendSince,
} from "./storage.server";
import { designInput } from "./validation";
import { buildPrompt, buildEditPrompt, buildFinalPrompt, isOutdoor } from "./generation-prompts";
import { maxOutputPixels, outputSize, orientationSize, pngDimensions } from "./image-size";
import { attachPreview } from "./room-actions.server";
import { analyzeLayout } from "./layout.server";
import { assertCurrentGuide, prepareRoomGuide } from "./room-guide.server";
import {
  defaultImageModel,
  defaultImageSettings,
  finalImageSettings,
  outputCost,
} from "./image-settings";
import { acquireHeavyWork } from "./heavy-work.server";
import { generationError, retryImageRequest } from "./image-errors.server";

import type { ImageSettings } from "./image-settings";
import type { Design } from "./types";
import type { z } from "zod";
function mediaType(key: string) {
  return key.endsWith(".png") ? "image/png" : key.endsWith(".webp") ? "image/webp" : "image/jpeg";
}
async function loadReference(key: string) {
  const bytes = await load(key);
  if (!bytes) throw new Error("A reference image is missing. Please upload it again.");
  return bytes;
}
async function loadDesign(key: string) {
  const bytes = await load(key);
  if (!bytes) throw new Error("The design image is missing.");
  return bytes;
}
/** Keep prompts beside the image to limit the size of room metadata. */
const promptKeyFor = (designKey: string) => designKey.replace(/\.png$/, "-prompt.txt");
/** Only decode provider PNGs, one at a time under the existing heavy-work lease. */
async function generatedPreview(image: Buffer) {
  const size = pngDimensions(image);
  if (!size || size.width * size.height > maxOutputPixels) return;
  try {
    const { default: sharp } = await import("sharp");
    return await sharp(image, { limitInputPixels: maxOutputPixels })
      .resize({ width: 320, height: 320, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch {
    // Keep the paid result. The studio can still build a preview from the original.
    console.warn("Could not prepare a design thumbnail. Using the browser fallback.");
  }
}
/** The placement pre-pass only helps when there are products to place in a furnished room. */
function wantsPlacementPlan(mode: z.infer<typeof designInput>["mode"], refKinds: string[]) {
  return (mode === "redesign" || mode === "stage") && refKinds.includes("product");
}
const defaultDailyCapUsd = 10;
/**
 * Refuse paid image work once a user's recorded image spend in the last 24 hours reaches
 * GENERATION_DAILY_CAP_USD. Call it while holding the user's lease, so no other job of theirs is
 * still adding spend. Spend is recorded per provider call: a job admitted under the cap can end
 * above it.
 */
function assertDailyBudget(owner: string) {
  const configured = Number(ENV.GENERATION_DAILY_CAP_USD ?? defaultDailyCapUsd);
  const cap = Number.isFinite(configured) && configured >= 0 ? configured : defaultDailyCapUsd;
  if (spendSince(owner, Date.now() - 86_400_000) >= cap)
    throw new Response(
      `You have reached the image budget of $${cap.toFixed(2)} per 24 hours. Try again later.`,
      { status: 429 },
    );
}
/**
 * Claim the per-user paid-generation lease and the server-wide heavy-work slot, then run the
 * admission checks; release both if anything before job creation fails.
 */
async function admitJob<T>(owner: string, roomId: string, ttl: number, prepare: () => Promise<T>) {
  let releaseWork = () => {};
  let claimed = false;
  try {
    if (!claimGeneration(owner, ttl))
      throw new Error("A design is already being generated. Please wait for it to finish.");
    claimed = true;
    assertDailyBudget(owner);
    releaseWork = acquireHeavyWork();
    const prepared = await prepare();
    return { job: createJob(owner, roomId), releaseWork, prepared };
  } catch (error) {
    try {
      if (claimed) releaseGeneration(owner);
    } finally {
      releaseWork();
    }
    throw error;
  }
}
function requireRoom(owner: string, roomId: string, action: string) {
  if (!aiConnection().apiKey)
    throw new Error(`Configure an AI provider on the server to ${action} a design.`);
  const room = roomFields(owner, roomId);
  if (!room) throw new Response("Room not found", { status: 404 });
  return room;
}
/** Record a provider call as soon as it is billed, whether or not its design is kept. */
function billGeneration(
  owner: string,
  quality: ImageSettings["quality"],
  size: string,
  outputTokens?: number,
) {
  const model = defaultImageModel;
  const outputCostUsd = outputCost(model, outputTokens);
  const generation = { model, quality, size, outputTokens, outputCostUsd };
  recordUsage(owner, generation);
  return generation;
}
async function renderImage(
  owner: string,
  prompt: string,
  images: Uint8Array[],
  size: `${number}x${number}`,
  quality: ImageSettings["quality"],
  signal: AbortSignal,
) {
  const model = aiProvider().image(requestModel(defaultImageModel));
  const result = await retryImageRequest(
    () =>
      generateImage({
        model,
        // Even an empty image list selects the edit endpoint, which needs an input image.
        prompt: images.length ? { text: prompt, images } : prompt,
        size,
        providerOptions: { openai: { quality, outputFormat: "png" } },
        n: 1,
        maxRetries: 0,
        abortSignal: signal,
      }),
    signal,
  );
  return {
    base64: result.image.base64,
    generation: billGeneration(owner, quality, size, result.usage?.outputTokens),
  };
}
/** Publish an edit or a final render and its media in one commit. */
async function persistDesign(
  owner: string,
  roomId: string,
  design: Design,
  base64: string,
  prompt: string,
) {
  const image = Buffer.from(base64, "base64");
  const preview = await generatedPreview(image);
  return mutateRoom(owner, roomId, ({ prepend }) => {
    writeObject(design.key, image, "image/png");
    writeObject(design.promptKey!, prompt, "text/plain");
    if (preview) attachPreview(owner, roomId, design, preview);
    prepend([design]);
    return design.id;
  });
}
export async function startGeneration(owner: string, raw: z.input<typeof designInput>) {
  const input = designInput.parse(raw);
  const settings = input.imageSettings ?? defaultImageSettings;
  const room = requireRoom(owner, input.roomId, "generate");
  const base =
    input.baseId && input.mode !== "freestyle"
      ? room.assets.find((a) => a.id === input.baseId && a.kind === "room")
      : undefined;
  if (input.baseId && input.mode !== "freestyle" && !base)
    throw new Error("Choose a room photo as your base view.");
  const context = base
    ? room.assets.filter((a) => a.kind === "room" && a.id !== base.id).slice(0, 3)
    : [];
  const selected = input.assetIds
    .map((id) => room.assets.find((a) => a.id === id && a.kind !== "room"))
    .filter((a) => !!a);
  if (selected.length !== input.assetIds.length)
    throw new Response("Choose references from this room.", { status: 400 });
  // Empty mode never uses references; sending them only invites the model to add furniture.
  const refs = input.mode === "empty" ? [] : selected;
  const previous = input.previousDesignId
    ? designById(owner, room.id, input.previousDesignId)
    : undefined;
  if (input.previousDesignId && !previous) throw new Error("Previous design not found.");
  const count = input.count ?? 1;
  const ttl = 120_000 + count * 300_000;
  const {
    job,
    releaseWork,
    prepared: { guide, originalPhotos, images },
  } = await admitJob(owner, room.id, ttl, async () => {
    const guide = input.roomGuide
      ? await prepareRoomGuide(owner, room, input.roomGuide)
      : undefined;
    const originalPhotos = guide ? guide.photos : base ? [base, ...context] : [];
    const ordered = [...originalPhotos, ...refs];
    assertImageBudget(
      [...ordered.map((a) => a.key), ...(previous ? [previous.key] : [])],
      guide?.image.byteLength,
    );
    const images = await Promise.all(ordered.map((asset) => loadReference(asset.key)));
    if (guide) images.unshift(guide.image);
    await mutateRoom(owner, room.id, ({ room: target }) => {
      if (input.roomGuide) assertCurrentGuide(target, input.roomGuide.resultId);
      target.notes = input.notes;
      target.style = input.style;
      target.measurements = input.measurements;
      target.imageSettings = settings;
    });
    return { guide, originalPhotos, images };
  });
  void settleGeneration(
    owner,
    job.id,
    async () => {
      const current = roomFields(owner, room.id);
      if (!current) throw new Error("Room was removed before generation started.");
      if (input.roomGuide) assertCurrentGuide(current, input.roomGuide.resultId);
      const plan =
        guide ||
        !base ||
        isOutdoor(room.type) ||
        !wantsPlacementPlan(
          input.mode,
          refs.map((r) => r.kind),
        )
          ? null
          : await analyzeLayout({
              mode: input.mode,
              baseImage: images[0],
              mediaType: mediaType(base.key),
              roomType: room.type === "Other" ? "room" : room.type.toLowerCase(),
              references: refs.map((r) => ({
                name: r.name,
                kind: r.kind,
                dimensions: r.dimensions,
              })),
              measurements: input.measurements,
              style: input.style,
              brief: input.notes,
            });
      const prompt = buildPrompt(
        room.type,
        input,
        refs,
        originalPhotos.length + (guide ? 1 : 0),
        plan || undefined,
        guide?.constraints,
      );
      if (previous) {
        const bytes = await load(previous.key);
        if (!bytes) throw new Error("The previous design image is missing. Choose another design.");
        images.push(bytes);
      }
      const size =
        input.mode === "freestyle"
          ? orientationSize(input.orientation)
          : guide || settings.size === "photo"
            ? guide || base
              ? outputSize(images[0])
              : previous
                ? outputSize(images[images.length - 1])
                : orientationSize(input.orientation)
            : settings.size;
      const deadline = AbortSignal.timeout(ttl - 30_000);
      const designs: Design[] = [];
      // Stage originals one at a time. Only the small JPEGs wait for the batch commit.
      const previews = new Map<Design, Uint8Array>();
      // Variations share one prompt: stored once, after every image succeeds.
      const promptKey = `${ownerPrefix(owner)}${room.id}/${crypto.randomUUID()}-prompt.txt`;
      try {
        await forEachInOrder(Array.from({ length: count }), async () => {
          const signal = AbortSignal.any([deadline, AbortSignal.timeout(270_000)]);
          // Scope each response to one iteration and save it before requesting the next.
          const { base64, generation } = await renderImage(
            owner,
            prompt,
            images,
            size,
            settings.quality,
            signal,
          );
          const createdAt = new Date().toISOString();
          const id = crypto.randomUUID();
          const design = {
            id,
            key: `${ownerPrefix(owner)}${room.id}/${id}.png`,
            prompt: input.notes,
            promptKey,
            createdAt,
            baseId: base?.id ?? "",
            plan: plan || undefined,
            mode: input.mode,
            inferred: input.fillGaps || undefined,
            generation,
            guide: guide && {
              ...guide.constraints.capture,
              key: `${ownerPrefix(owner)}${room.id}/${id}-guide.jpeg`,
              layoutKey: `${ownerPrefix(owner)}${room.id}/${id}-layout.json`,
              photoIds: originalPhotos.map((photo) => photo.id),
              assetIds: refs.map((ref) => ref.id),
              previousDesignId: previous?.id,
              style: input.style,
              measurements: input.measurements,
              people: input.people,
              lighting: input.lighting,
            },
          };
          designs.push(design);
          const image = Buffer.from(base64, "base64");
          await save(design.key, image, "image/png");
          const preview = await generatedPreview(image);
          if (preview) previews.set(design, preview);
          if (design.guide && guide) {
            await save(design.guide.key, guide.image, "image/jpeg");
            await save(design.guide.layoutKey, guide.snapshot, "application/json");
          }
        });
        return await mutateRoom(owner, room.id, ({ prepend }) => {
          writeObject(promptKey, prompt, "text/plain");
          for (const [design, preview] of previews) attachPreview(owner, room.id, design, preview);
          prepend(designs);
          return designs[0].id;
        });
      } catch (error) {
        for (const design of designs) {
          for (const key of [
            design.key,
            design.promptKey,
            design.guide?.key,
            design.guide?.layoutKey,
          ]) {
            if (key) remove(key);
          }
        }
        throw error;
      }
    },
    releaseWork,
  ).catch((error) => console.error("Could not settle generation job", error));
  return { jobId: job.id };
}
/** Re-render a chosen draft at maximum quality, keeping its content unchanged. */
export async function startFinalRender(owner: string, input: { roomId: string; designId: string }) {
  const room = requireRoom(owner, input.roomId, "render");
  const source = designById(owner, room.id, input.designId);
  if (!source) throw new Error("Design not found.");
  const {
    job,
    releaseWork,
    prepared: bytes,
  } = await admitJob(owner, room.id, 300_000, async () => {
    assertImageBudget([source.key]);
    return loadDesign(source.key);
  });
  void settleGeneration(
    owner,
    job.id,
    async () => {
      const prompt = buildFinalPrompt();
      const { base64, generation } = await renderImage(
        owner,
        prompt,
        [bytes],
        outputSize(bytes),
        finalImageSettings.quality,
        AbortSignal.timeout(270_000),
      );
      const id = crypto.randomUUID();
      const key = `${ownerPrefix(owner)}${room.id}/${id}.png`;
      const design: Design = {
        id,
        key,
        prompt: source.prompt,
        promptKey: promptKeyFor(key),
        createdAt: new Date().toISOString(),
        baseId: source.baseId,
        plan: source.plan,
        mode: "final",
        inferred: source.inferred,
        generation,
      };
      return persistDesign(owner, room.id, design, base64, prompt);
    },
    releaseWork,
  ).catch((error) => console.error("Could not settle final render job", error));
  return { jobId: job.id };
}

class ImageApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly responseBody: string,
  ) {
    super(`The image edit failed (${statusCode}). ${responseBody.slice(0, 300)}`);
  }
}

export async function startEditGeneration(
  owner: string,
  input: {
    roomId: string;
    designId: string;
    prompt: string;
    mask: Uint8Array<ArrayBuffer>;
    assetIds?: string[];
  },
) {
  const room = requireRoom(owner, input.roomId, "edit");
  const source = designById(owner, room.id, input.designId);
  if (!source) throw new Error("Design not found.");
  const refs = (input.assetIds ?? []).map((id) =>
    room.assets.find((a) => a.id === id && a.kind !== "room"),
  );
  if (refs.some((ref) => !ref))
    throw new Response("Choose references from this room.", { status: 400 });
  const references = refs.filter((ref) => !!ref);
  const type = mediaType(source.key);
  const {
    job,
    releaseWork,
    prepared: { sourceBytes, size, refBytes },
  } = await admitJob(owner, room.id, 300_000, async () => {
    assertImageBudget([source.key, ...references.map((r) => r.key)], input.mask.byteLength);
    const sourceBytes = await loadDesign(source.key);
    if (type !== "image/png") throw new Error("Only PNG designs can be brush-edited.");
    const dims = pngDimensions(sourceBytes);
    const mask = pngDimensions(input.mask);
    if (!dims || !mask || dims.width !== mask.width || dims.height !== mask.height)
      throw new Error("The mask must be a PNG with the same dimensions as the design.");
    const refBytes = await Promise.all(
      references.map(async (ref) => ({
        bytes: await loadReference(ref.key),
        type: mediaType(ref.key),
      })),
    );
    // The mask only matches at the source's exact size.
    return { sourceBytes, size: `${dims.width}x${dims.height}`, refBytes };
  });
  void settleGeneration(
    owner,
    job.id,
    async () => {
      // Keep the source's detail level so the edit does not degrade the rest of the image.
      const quality =
        source.generation?.quality ?? room.imageSettings?.quality ?? defaultImageSettings.quality;
      const prompt = buildEditPrompt(
        input.prompt,
        references.map((ref) => ({ name: ref.name, kind: ref.kind, dimensions: ref.dimensions })),
      );
      const form = new FormData();
      form.set("model", requestModel(defaultImageModel));
      form.set("prompt", prompt);
      const imageField = refBytes.length ? "image[]" : "image";
      form.append(
        imageField,
        new Blob([sourceBytes as Uint8Array<ArrayBuffer>], { type }),
        "design.png",
      );
      refBytes.forEach((ref, i) =>
        form.append(
          imageField,
          new Blob([ref.bytes as Uint8Array<ArrayBuffer>], { type: ref.type }),
          `reference-${i + 1}`,
        ),
      );
      form.set("mask", new Blob([input.mask], { type: "image/png" }), "mask.png");
      form.set("n", "1");
      form.set("size", size);
      form.set("quality", quality);
      form.set("output_format", "png");
      const signal = AbortSignal.timeout(270_000);
      const data = await retryImageRequest(async () => {
        const response = await fetch(`${aiConnection().baseURL}/images/edits`, {
          method: "POST",
          headers: { Authorization: `Bearer ${aiConnection().apiKey}` },
          body: form,
          signal,
        });
        if (!response.ok) throw new ImageApiError(response.status, await response.text());
        return (await response.json()) as {
          data?: { b64_json?: string }[];
          usage?: { output_tokens?: number };
        };
      }, signal);
      const generation = billGeneration(owner, quality, size, data.usage?.output_tokens);
      const b64 = data.data?.[0]?.b64_json;
      if (!b64) throw new Error("The image edit returned no image.");
      const key = `${ownerPrefix(owner)}${room.id}/${crypto.randomUUID()}.png`;
      const design: Design = {
        id: crypto.randomUUID(),
        key,
        prompt: input.prompt,
        promptKey: promptKeyFor(key),
        createdAt: new Date().toISOString(),
        baseId: source.baseId,
        mode: "edit",
        assetIds: references.length ? references.map((r) => r.id) : undefined,
        generation,
      };
      return persistDesign(owner, room.id, design, b64, prompt);
    },
    releaseWork,
  ).catch((error) => console.error("Could not settle edit job", error));
  return { jobId: job.id };
}
export async function settleGeneration(
  owner: string,
  jobId: string,
  work: () => Promise<string>,
  releaseWork?: () => void,
) {
  try {
    finishJob(owner, jobId, { designId: await work() });
  } catch (error) {
    finishJob(owner, jobId, {
      error: generationError(error),
    });
  } finally {
    try {
      releaseGeneration(owner);
    } finally {
      releaseWork?.();
    }
  }
}
