import { qualityOptions, sizeOptions } from "./image-settings";
import { designModes, peopleOptions, lightingOptions, orientations } from "./design-options";
import { z } from "zod";
import { roomModelInput } from "./room-model";
import { roomGuideInput } from "./room-guide";
export const roomInput = z.object({
  name: z.string().trim().max(100).optional(),
  type: z.string().trim().min(1).max(60).default("Living room"),
});
export function roomName(type: string, taken: string[]) {
  const existing = new Set(taken);
  let name = type;
  for (let n = 2; existing.has(name); n++) name = `${type} ${n}`;
  return name;
}
const imageSettings = z.object({
  quality: z.enum(qualityOptions.map((option) => option.value)),
  size: z.enum(sizeOptions.map((option) => option.value)),
});
export const designInput = z.object({
  roomId: z.uuid(),
  baseId: z.uuid().optional(),
  notes: z.string().max(4000),
  style: z.string().max(100),
  assetIds: z.array(z.uuid()).max(10),
  previousDesignId: z.uuid().optional(),
  mode: z.enum(designModes).default("redesign"),
  count: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]).default(1),
  orientation: z.enum(orientations).default("landscape"),
  measurements: z.string().trim().max(200).default(""),
  people: z.enum(peopleOptions).default("none"),
  lighting: z.enum(lightingOptions).default("natural"),
  fillGaps: z.boolean().optional(),
  roomGuide: roomGuideInput.optional(),
  imageSettings: imageSettings.optional(),
});
export const uuid = z.uuid();
export const editInput = z.object({
  roomId: uuid,
  designId: uuid,
  prompt: z.string().trim().min(1).max(1000),
  assetIds: z.array(uuid).max(4).default([]),
});
/** Re-render an approved draft at maximum detail without design changes. */
export const finalRenderInput = z.object({ roomId: uuid, designId: uuid, final: z.literal(true) });

export const roomUpdate = z.union([
  z.object({ roomId: uuid, model: roomModelInput }),
  z.object({ roomId: uuid, assetId: uuid, dimensions: z.string().trim().max(200) }),
  z.object({
    roomId: uuid,
    notes: z.string().max(4000),
    style: z.string().max(100),
    imageSettings: imageSettings.optional(),
  }),
  z.object({ roomId: uuid, name: z.string().trim().min(1).max(100) }),
  z.object({ roomId: uuid, designId: uuid, starred: z.boolean() }),
]);
export const roomDelete = z
  .object({
    roomId: uuid,
    assetId: uuid.optional(),
    designId: uuid.optional(),
  })
  .refine((value) => !(value.assetId && value.designId), "Choose one item to delete.");

const coordinate = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
export const photoMatchesInput = z
  .object({
    aId: z.uuid(),
    bId: z.uuid(),
    points: z
      .array(z.object({ a: coordinate, b: coordinate }))
      .min(12)
      .max(64),
  })
  .refine((value) => value.aId !== value.bId, "Choose two different photos.")
  .refine(
    (value) =>
      (["a", "b"] as const).every(
        (side) => new Set(value.points.map((p) => p[side].join(":"))).size === value.points.length,
      ),
    "Mark different details for each match.",
  );
export const reconstructionInput = z.object({
  roomId: z.uuid(),
  mode: z.enum(["classical", "ai-layout", "modal"]).default("classical"),
  matches: photoMatchesInput.optional(),
});
