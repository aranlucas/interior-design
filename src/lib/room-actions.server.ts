import { mutateRoom, ownerPrefix, remove, writeObject } from "./storage.server";
import { roomUpdate } from "./validation";
import { roomModel } from "./room-model";
import { jpegDimensions } from "./image-size";
import type { Asset, DesignChange, Room, RoomFields } from "./types";

type Attachment = [
  owner: string,
  roomId: string,
  metadata: Omit<Asset, "id" | "key" | "previewKey">,
  bytes: Uint8Array,
  contentType: string,
  preview?: Uint8Array,
];
export function attachAsset(...input: Attachment): Promise<Room>;
export function attachAsset(...input: [...Attachment, changeOnly: boolean]): Promise<RoomFields>;
export async function attachAsset(...input: [...Attachment, changeOnly?: boolean]) {
  const [owner, roomId, metadata, bytes, contentType, preview, changeOnly] = input;
  const id = crypto.randomUUID();
  const key = `${ownerPrefix(owner)}${roomId}/${id}.${contentType.split("/")[1]}`;
  return mutateRoom(owner, roomId, ({ room, full }) => {
    if (room.assets.length >= 16) throw new Error("A room can hold up to 16 reference photos.");
    writeObject(key, bytes, contentType);
    const asset: Asset = { ...metadata, id, key };
    if (preview) attachPreview(owner, roomId, asset, preview);
    room.assets.push(asset);
    return changeOnly ? room : full();
  });
}

export async function deleteAsset(
  owner: string,
  roomId: string,
  assetId: string,
  changeOnly = false,
) {
  return mutateRoom(owner, roomId, ({ room, full }) => {
    const asset = room.assets.find((a) => a.id === assetId);
    for (const key of [asset?.key, asset?.previewKey]) {
      if (key?.startsWith(`${ownerPrefix(owner)}${roomId}/`)) remove(key);
    }
    room.assets = room.assets.filter((a) => a.id !== assetId);
    if (room.model) room.model = roomModel(room.model, room.assets);
    return changeOnly ? room : full();
  });
}

type UpdateReply = "room" | "draft" | "change";
export function updateRoom(owner: string, value: unknown): Promise<Room>;
export function updateRoom(
  owner: string,
  value: unknown,
  reply: UpdateReply,
): Promise<RoomFields | Pick<Room, "notes" | "style" | "imageSettings"> | DesignChange>;
export async function updateRoom(owner: string, value: unknown, reply: UpdateReply = "room") {
  const input = roomUpdate.parse(value);
  return mutateRoom(owner, input.roomId, (record) => {
    if ("designId" in input) {
      record.editDesign(input.designId, (design) => {
        design.starred = input.starred;
      });
      if (reply === "change") return { designId: input.designId, starred: input.starred };
    }
    const { room, full } = record;
    if ("model" in input) {
      for (const id of Object.values(input.model.walls)) {
        if (id && !room.assets.some((a) => a.id === id && a.kind === "room"))
          throw new Response("Choose a room photo from this room for each wall.", { status: 400 });
      }
      room.model = input.model;
    } else if ("assetId" in input) {
      const asset = room.assets.find((a) => a.id === input.assetId && a.kind !== "room");
      if (!asset) throw new Response("Reference not found", { status: 404 });
      asset.dimensions = input.dimensions;
    } else if ("name" in input) room.name = input.name;
    else if ("notes" in input) {
      room.notes = input.notes;
      room.style = input.style;
      if (input.imageSettings) room.imageSettings = input.imageSettings;
    }
    if (reply === "draft") {
      const { notes, style, imageSettings } = room;
      return { notes, style, imageSettings };
    }
    return reply === "change" ? room : full();
  });
}
type DesignInput = [owner: string, roomId: string, designId: string];
export function deleteDesign(...input: DesignInput): Promise<Room>;
export function deleteDesign(
  ...input: [...DesignInput, changeOnly: boolean]
): Promise<Room | DesignChange>;
export async function deleteDesign(
  owner: string,
  roomId: string,
  designId: string,
  changeOnly = false,
) {
  return mutateRoom(owner, roomId, ({ removeDesign, full, usesPrompt }) => {
    const design = removeDesign(designId);
    if (design.key.startsWith(ownerPrefix(owner))) remove(design.key);
    // Variations from one run share a prompt; keep it while a sibling still uses it.
    const sharedPrompt = design.promptKey && usesPrompt(design.promptKey);
    for (const key of [
      sharedPrompt ? undefined : design.promptKey,
      design.previewKey,
      design.guide?.key,
      design.guide?.layoutKey,
    ]) {
      if (key?.startsWith(`${ownerPrefix(owner)}${roomId}/`)) remove(key);
    }
    return changeOnly ? { deletedDesignId: designId } : full();
  });
}

export const PREVIEW_EDGE = 640;
const PREVIEW_BYTES = 400_000;

export async function previewBytes(file: FormDataEntryValue | null) {
  if (!(file instanceof File) || !file.size || file.size > PREVIEW_BYTES)
    throw new Response("Attach a JPEG preview under 400 KB.", { status: 400 });
  return new Uint8Array(await file.arrayBuffer());
}

/** Preview URLs are immutable. Two tabs backfilling the same item must keep the first JPEG. */
export function attachPreview(
  owner: string,
  roomId: string,
  item: { id: string; previewKey?: string },
  bytes: Uint8Array,
) {
  const dims = jpegDimensions(bytes);
  if (!dims || bytes.byteLength > PREVIEW_BYTES || Math.max(dims.width, dims.height) > PREVIEW_EDGE)
    throw new Response(`Upload a JPEG preview up to ${PREVIEW_EDGE} px.`, { status: 400 });
  if (item.previewKey) return;
  item.previewKey = `${ownerPrefix(owner)}${roomId}/${item.id}-preview.jpeg`;
  writeObject(item.previewKey, bytes, "image/jpeg");
}

type PreviewInput = [owner: string, roomId: string, designId: string, bytes: Uint8Array];
export function saveDesignPreview(...input: PreviewInput): Promise<Room>;
export function saveDesignPreview(
  ...input: [...PreviewInput, previewOnly: boolean]
): Promise<Room | { previewKey: string }>;
export async function saveDesignPreview(
  owner: string,
  roomId: string,
  designId: string,
  bytes: Uint8Array,
  previewOnly = false,
) {
  return mutateRoom(owner, roomId, ({ editDesign, full }) => {
    const design = editDesign(designId, (item) => attachPreview(owner, roomId, item, bytes));
    return previewOnly ? { previewKey: design.previewKey! } : full();
  });
}

export async function saveAssetPreview(
  owner: string,
  roomId: string,
  assetId: string,
  bytes: Uint8Array,
) {
  return mutateRoom(owner, roomId, ({ room }) => {
    const asset = room.assets.find((a) => a.id === assetId);
    if (!asset) throw new Response("Photo not found", { status: 404 });
    attachPreview(owner, roomId, asset, bytes);
    return asset.previewKey!;
  });
}
