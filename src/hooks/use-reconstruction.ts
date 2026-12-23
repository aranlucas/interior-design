import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { StudioState } from "./use-studio";
import type { ReconstructionJob, RoomFields } from "../lib/types";
import type { PhotoMatches, ReconstructedScene } from "../lib/reconstruction";
import type { AiRoomLayout } from "../lib/ai-room-layout";
import {
  pointFormat,
  pointContentType,
  decodeViewerPoints,
  type ViewerScene,
} from "../lib/dense-preview";
import { api, request, json, studioUrls } from "../lib/studio-client";

export function useReconstruction(state: StudioState) {
  const room = state.room!;
  const client = useQueryClient();
  const key = ["reconstruction", room.id];
  const visible = state.shown === "room";
  const status = useQuery({
    queryKey: key,
    enabled: visible,
    queryFn: ({ signal }) =>
      api<{
        reconstruction?: ReconstructionJob;
        available: boolean;
        aiAvailable: boolean;
        modalAvailable: boolean;
      }>(`/api/reconstruct?roomId=${room.id}&statusOnly=1`, { signal }),
    refetchInterval: (query) =>
      query.state.data?.reconstruction?.status === "running" ? 1500 : false,
  });
  // Progress updates belong to this view. Never overwrite a user's ongoing room edits with a poll.
  const job = status.data ? status.data.reconstruction : room.reconstruction;
  const result = job?.result;
  const scene = useQuery({
    queryKey: ["reconstruction-result", room.id, result?.id],
    enabled: visible && !!result,
    queryFn: async ({ signal }): Promise<ViewerScene> => {
      const url = `/api/reconstruct?roomId=${room.id}&resultId=${result!.id}`;
      const response = await request(
        result?.kind === "dense" ? url + "&format=" + pointFormat : url,
        { signal },
      );
      if (response.headers.get("Content-Type")?.split(";")[0] === pointContentType)
        return decodeViewerPoints(new Uint8Array(await response.arrayBuffer()));
      return response.json();
    },
    staleTime: Infinity,
  });
  const build = useMutation({
    mutationFn: async ({
      matches,
      mode,
    }: {
      matches?: PhotoMatches;
      mode: "classical" | "ai-layout" | "modal";
    }) => {
      const response = await api<{ room: RoomFields }>(
        studioUrls.reconstructionChanges,
        json({ roomId: room.id, matches, mode }),
      );
      await state.update(response.room);
      client.setQueryData(key, { ...status.data, reconstruction: response.room.reconstruction });
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const cancel = useMutation({
    mutationFn: async () => {
      await api("/api/reconstruct", {
        ...json({ roomId: room.id, jobId: job!.id }),
        method: "DELETE",
      });
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const saveLayout = useMutation({
    mutationFn: async (layout: AiRoomLayout) => {
      const response = await api<{ room: RoomFields; scene: ReconstructedScene }>(
        studioUrls.reconstructionChanges,
        {
          ...json({ roomId: room.id, resultId: result!.id, layout }),
          method: "PATCH",
        },
      );
      client.setQueryData(["reconstruction-result", room.id, result?.id], response.scene);
      client.setQueryData(key, { ...status.data, reconstruction: response.room.reconstruction });
      await state.update(response.room);
    },
  });
  return { job, status, scene, build, cancel, saveLayout };
}
