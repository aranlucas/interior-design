import type { z } from "zod";
import type { photoMatchesInput } from "./validation";
import type { Asset, ReconstructionResult } from "./types";
import type { AiRoomLayout } from "./ai-room-layout";

export type PhotoMatches = z.infer<typeof photoMatchesInput>;
export type RecoveredCamera = {
  assetId: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
};
export type ReconstructedScene = {
  version: 1;
  kind: "sparse" | "ai-layout" | "dense";
  positions: number[];
  colors: number[];
  cameras: RecoveredCamera[];
  layout?: AiRoomLayout;
  sourcePhotoIds?: string[];
  model?: string;
};
export function reconstructionIsCurrent(result: ReconstructionResult, photos: Asset[]) {
  return (
    result.photoIds.length === photos.length &&
    result.photoIds.every((id) => photos.some((p) => p.id === id))
  );
}
