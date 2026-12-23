import type { Design, RoomFields } from "./types";

// Recent designs can expand their details offline. Older ones keep everything
// needed to display, compare, save, edit and download without another request.
export const recentDesigns = 24;
type DesignSummary = Pick<
  Design,
  "id" | "baseId" | "createdAt" | "mode" | "inferred" | "starred"
> & {
  image?: string;
  thumbnail?: true | string;
  guide?: Pick<NonNullable<Design["guide"]>, "key">;
  generation?: Pick<NonNullable<Design["generation"]>, "quality" | "size">;
  plan?: true;
};

export type HistoryEntry = Design | DesignSummary;
export type StudioRoom = RoomFields & { designs: HistoryEntry[]; mediaPrefix?: string };

// Generated files have predictable names. Keep explicit keys for any other
// naming convention, including older rooms and imported records.
export function summarizeDesign(design: Design, prefix: string): DesignSummary {
  const {
    id,
    baseId,
    createdAt,
    mode,
    starred,
    inferred,
    key,
    previewKey,
    generation,
    guide,
    plan,
  } = design;
  const path = prefix + id;
  return {
    id,
    baseId,
    createdAt,
    ...(mode && { mode }),
    ...(starred && { starred }),
    ...(inferred && { inferred }),
    ...(key !== path + ".png" && { image: key }),
    ...(previewKey && { thumbnail: previewKey === path + "-preview.jpeg" ? true : previewKey }),
    ...(generation && { generation: { quality: generation.quality, size: generation.size } }),
    ...(guide && { guide: { key: guide.key } }),
    ...(plan && { plan: true }),
  };
}

export function designImage(entry: HistoryEntry, prefix?: string) {
  if ("key" in entry) return entry;
  if (!prefix) throw new Error("Missing room media path.");
  const path = prefix + entry.id;
  return {
    ...entry,
    key: entry.image ?? path + ".png",
    previewKey: entry.thumbnail === true ? path + "-preview.jpeg" : entry.thumbnail,
  };
}
