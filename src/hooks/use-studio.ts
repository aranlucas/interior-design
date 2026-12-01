import { forEachInOrder } from "../lib/for-each-in-order";
import { focalLength35mm } from "../lib/exif";
import { applyWatchedJob } from "../lib/watched-job";
import { generationOptions, sessionOptions } from "../lib/studio-queries";
import { findProblems, useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useStudioData, studioRoomsQuery, studioRoomQuery } from "../lib/studio-data";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { useStudioError } from "../lib/studio-feedback";
import { useRoomDrafts } from "./use-room-drafts";
import type { RoomGuide } from "../lib/room-guide";
import type { Room, Asset, Design } from "../lib/types";
import {
  api,
  studioUrls,
  json,
  compress,
  type View,
  type Mode,
  type People,
  type Lighting,
  type Orientation,
} from "../lib/studio-client";
function studioSelection(room: Room | undefined, baseId: string, designId: string, view: View) {
  const photos = room?.assets.filter((a) => a.kind === "room") || [];
  const refs = room?.assets.filter((a) => a.kind !== "room") || [];
  const base = photos.find((a) => a.id === baseId) || photos[0];
  const design =
    room?.designs.find((d) => d.id === designId) ||
    room?.designs.find((d) => d.baseId === base?.id);
  const shown = view === "room" ? "room" : design ? view : "photo";
  const active = shown === "design" || shown === "compare" ? design : undefined;
  const before = design && photos.find((a) => a.id === design.baseId);
  return { photos, refs, base, design, shown, active, before } as const;
}

function useStudioRoom(roomId: string) {
  const sessionQuery = useQuery(sessionOptions());
  const session = sessionQuery.data;
  const { data: all = [], health } = useLiveQuery({
    ...studioRoomsQuery,
    query: session?.user ? studioRoomsQuery.query : () => undefined,
  });
  const { data: room, health: roomHealth } = useLiveQuery({
    ...studioRoomQuery(roomId),
    query: roomId ? studioRoomQuery(roomId).query : () => undefined,
  });
  const problemHealth = roomHealth?.hasErrors ? roomHealth : health;
  const roomProblem = problemHealth && findProblems(problemHealth)[0];
  const queryError = sessionQuery.error || roomProblem?.error || roomProblem?.failureReason;
  return { session, all, room, roomError: queryError };
}

export function useStudio(roomId: string) {
  const { getRoom, update, change, runRoom, summaries, watching } = useStudioData();
  const queryClient = useQueryClient();
  const { session, all, room, roomError } = useStudioRoom(roomId);
  const navigate = useNavigate();
  const setRoomId = (id: string) =>
    id ? navigate({ to: "/rooms/$roomId", params: { roomId: id } }) : navigate({ to: "/rooms" });
  const rooms = getRoom(roomId);
  const [modal, setModal] = useState<"room" | "reference" | "rename" | null>(null);
  const [sizeAsset, setSizeAsset] = useState<Asset | null>(null);
  const setError = useStudioError();
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);

  const [baseId, setBaseId] = useState(() => room?.assets.find((a) => a.kind === "room")?.id || "");
  const [selected, setSelected] = useState<string[]>(
    () =>
      room?.assets
        .filter((a) => a.kind !== "room")
        .map((a) => a.id)
        .slice(-10) || [],
  );
  const [designId, setDesignId] = useState("");
  const [view, setView] = useState<View>("photo");
  const [split, setSplit] = useState(50);
  const [refine, setRefine] = useState(false);
  const [mode, setMode] = useState<Mode>("redesign");
  const [measurements, setMeasurements] = useState(() => room?.measurements || "");
  const [count, setCount] = useState<1 | 2 | 4 | 8>(1);
  const [orientation, setOrientation] = useState<Orientation>("landscape");
  const [people, setPeople] = useState<People>("none");
  const [lighting, setLighting] = useState<Lighting>("natural");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { draftFields, getDraft, saveStatus, imageSettings, setImageSettings } = useRoomDrafts(
    room,
    setError,
  );
  const jobQuery = useQuery({
    ...generationOptions(),
    enabled: !!session?.user && generationOptions().enabled,
  });
  const job = jobQuery.data?.job ?? null;
  const currentRoom = useRef(roomId);
  useLayoutEffect(() => {
    currentRoom.current = roomId;
  }, [roomId]);
  useEffect(() => {
    if (!jobQuery.data) return;
    const result = jobQuery.data;
    void applyWatchedJob(watching, result, {
      update,
      currentRoom: () => currentRoom.current,
      showDesign: (id) => {
        setDesignId(id);
        setView("design");
      },
      onError: setError,
    }).catch((error: unknown) => {
      setError(error instanceof Error ? error.message : "Could not update room.");
    });
  }, [jobQuery.data, watching, setError, update]);
  const generating = starting || (job?.status === "running" && job.roomId === roomId);
  const queryError = roomError || jobQuery.error;
  useEffect(() => {
    if (queryError) setError(queryError.message);
  }, [queryError, setError]);
  const { photos, refs, base, design, shown, active, before } = studioSelection(
    room,
    baseId,
    designId,
    view,
  );
  const locked = busy || starting || job?.status === "running";
  const me = session?.user;
  const signed = !!me;
  if (!active && refine) setRefine(false);
  async function run(task: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await runRoom(roomId, task);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }
  async function create(type: string) {
    await run(async () => {
      const r = await api<Room>(studioUrls.rooms, json({ type }));
      await update(r);
      await setRoomId(r.id);
      setModal(null);
    });
  }
  async function upload(
    files: FileList | File[] | null,
    kind: Asset["kind"],
    name?: string,
    url?: string,
    dimensions?: string,
  ) {
    if (!files?.length || !room) return;
    const id = room.id;
    const uploads = Array.from(files);
    await run(async () => {
      await forEachInOrder(uploads, async (file) => {
        // Compression re-encodes through a canvas and drops EXIF; read the lens first.
        const focal =
          kind === "room" && file.type === "image/jpeg"
            ? focalLength35mm(new Uint8Array(await file.slice(0, 256_000).arrayBuffer()))
            : undefined;
        const compressed = await compress(file);
        const data = new FormData();
        if (focal) data.set("focal35", String(focal));
        data.set("roomId", id);
        data.set("file", compressed);
        data.set("kind", kind);
        data.set("name", name || file.name.replace(/\.[^.]+$/, ""));
        if (url) data.set("url", url);
        if (dimensions) data.set("dimensions", dimensions);
        const r = await api<Room>(studioUrls.rooms, { method: "PATCH", body: data });
        await update(r);
        if (kind !== "room")
          setSelected((p) => [...p, r.assets[r.assets.length - 1].id].slice(-10));
        else {
          setBaseId((p) => p || r.assets.find((a) => a.kind === "room")?.id || "");
          if (id === currentRoom.current) setView("photo");
        }
      });
      setModal(null);
    });
  }
  async function reference(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const file = data.get("file");
    const fields = [
      String(data.get("kind")) as Asset["kind"],
      String(data.get("name") || ""),
      String(data.get("url") || ""),
      String(data.get("dimensions") || ""),
    ] as const;
    if (file instanceof File && file.size) {
      await upload([file], ...fields);
      return;
    }
    await run(async () => {
      const r = await api<Room>(
        studioUrls.importReference,
        json({
          roomId: room?.id,
          url: data.get("url"),
          name: data.get("name"),
          kind: data.get("kind"),
          dimensions: data.get("dimensions"),
        }),
      );
      await update(r);
      setSelected((p) => [...p, r.assets[r.assets.length - 1].id].slice(-10));
      setModal(null);
    });
  }
  async function saveSize(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!room || !sizeAsset) return;
    const data = new FormData(e.currentTarget);
    await run(async () => {
      const r = await api<Room>(studioUrls.rooms, {
        ...json({ roomId: room.id, assetId: sizeAsset.id, dimensions: data.get("dimensions") }),
        method: "PUT",
      });
      await update(r);
      setSizeAsset(null);
    });
  }
  async function renameRoom(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!room) return;
    const name = String(new FormData(e.currentTarget).get("name") || "").trim();
    await run(async () => {
      await change(
        async () => {
          await update(
            await api<Room>(studioUrls.rooms, {
              ...json({ roomId: room.id, name }),
              method: "PUT",
            }),
          );
        },
        () => {
          rooms.update(room.id, (draft) => {
            draft.name = name;
          });
          summaries.update(room.id, (draft) => {
            draft.name = name;
          });
        },
      );
      setModal(null);
    });
  }
  async function deleteDesign(id: string) {
    if (!room || !window.confirm("Delete this design? This permanently deletes its image.")) return;
    await run(async () => {
      await change(
        async () => {
          await update(
            await api<Room>(studioUrls.rooms, {
              ...json({ roomId: room.id, designId: id }),
              method: "DELETE",
            }),
          );
        },
        () =>
          rooms.update(room.id, (draft) => {
            draft.designs = draft.designs.filter((d) => d.id !== id);
          }),
      );
      if (design?.id === id) {
        setDesignId("");
        setView("design");
      }
    });
  }
  async function deleteCurrentRoom() {
    if (
      !room ||
      !window.confirm(
        `Delete “${room.name}”? This permanently deletes its photos, references, and designs.`,
      )
    )
      return;
    const id = room.id;
    await run(async () => {
      await change(
        async () => {
          await api<{ deletedRoomId: string }>(studioUrls.rooms, {
            ...json({ roomId: id }),
            method: "DELETE",
          });
          await rooms.utils.writeDelete(id);
          await summaries.utils.writeDelete(id);
        },
        () => {
          rooms.delete(id);
          summaries.delete(id);
        },
      );
      await setRoomId(all.find((r) => r.id !== id)?.id || "");
      setModal(null);
    });
  }
  async function deleteAsset(asset: Asset) {
    if (!room) return;
    await run(async () => {
      let r: Room = room;
      await change(
        async () => {
          r = await api<Room>(studioUrls.rooms, {
            ...json({ roomId: room.id, assetId: asset.id }),
            method: "DELETE",
          });
          await update(r);
        },
        () =>
          rooms.update(room.id, (draft) => {
            draft.assets = draft.assets.filter((a) => a.id !== asset.id);
          }),
      );
      setSelected((ids) => ids.filter((id) => id !== asset.id));
      if (asset.kind === "room") {
        setBaseId((id) =>
          id === asset.id ? r.assets.find((a) => a.kind === "room")?.id || "" : id,
        );
        setDesignId("");
        setView("design");
      }
    });
  }
  const generationMutation = useMutation({
    onSuccess: ({ jobId }) => seedWatch(jobId),
    mutationFn: (body: unknown) => api<{ jobId: string }>(studioUrls.generation, json(body)),
  });
  function seedWatch(jobId: string) {
    watching.current = jobId;
    queryClient.setQueryData(generationOptions().queryKey, {
      job: {
        id: jobId,
        owner: "",
        roomId,
        status: "running",
        error: null,
        designId: null,
        createdAt: "",
        updatedAt: "",
      },
    });
    return queryClient.invalidateQueries({ queryKey: generationOptions().queryKey });
  }
  async function generate(options?: {
    fillGaps?: boolean;
    roomGuide?: RoomGuide;
    assetIds?: string[];
  }) {
    if (!room) return;
    if (!base && mode !== "freestyle") return;
    setStarting(true);
    setError("");
    try {
      await queryClient.cancelQueries({ queryKey: generationOptions().queryKey });
      const photoLess = mode === "freestyle" || (refine && !!active && !active.baseId);
      await generationMutation.mutateAsync({
        roomId: room.id,
        baseId: photoLess ? undefined : base?.id,
        notes: getDraft().notes,
        style: getDraft().style,
        assetIds: options?.assetIds ?? selected,
        previousDesignId: refine ? active?.id : undefined,
        mode,
        count,
        orientation,
        measurements,
        people,
        lighting,
        fillGaps: options?.fillGaps,
        roomGuide: options?.roomGuide,
        imageSettings,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Generation failed.");
    } finally {
      setStarting(false);
    }
  }
  async function renderFinal(design: Design) {
    if (!room) return;
    setStarting(true);
    setError("");
    try {
      await queryClient.cancelQueries({ queryKey: generationOptions().queryKey });
      await generationMutation.mutateAsync({
        roomId: room.id,
        designId: design.id,
        final: true,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The final render failed.");
    } finally {
      setStarting(false);
    }
  }
  async function submitEdit(
    design: Design,
    instruction: string,
    mask: Blob,
    assetIds: string[] = [],
  ): Promise<boolean> {
    if (!room) return false;
    setStarting(true);
    setError("");
    try {
      await queryClient.cancelQueries({ queryKey: generationOptions().queryKey });
      const data = new FormData();
      data.set("roomId", room.id);
      data.set("designId", design.id);
      data.set("prompt", instruction);
      data.set("mask", mask, "mask.png");
      for (const id of assetIds) data.append("assetIds", id);
      const r = await api<{ jobId: string }>(studioUrls.editDesign, { method: "POST", body: data });
      await seedWatch(r.jobId);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "The edit failed.");
      return false;
    } finally {
      setStarting(false);
    }
  }
  async function toggleStarred(designId: string) {
    if (!room) return;
    const starred = !room.designs.find((d) => d.id === designId)?.starred;
    await run(async () => {
      await change(
        async () => {
          await update(
            await api<Room>(studioUrls.rooms, {
              ...json({ roomId: room.id, designId, starred }),
              method: "PUT",
            }),
          );
        },
        () =>
          rooms.update(room.id, (draft) => {
            const design = draft.designs.find((d) => d.id === designId);
            if (design) design.starred = starred;
          }),
      );
    });
  }
  function drop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (!locked) void upload(e.dataTransfer.files, "room");
  }

  return {
    session,
    all,
    roomId,
    setRoomId,
    modal,
    setModal,
    sizeAsset,
    setSizeAsset,
    busy,
    job,
    generating,
    setBaseId,
    selected,
    setSelected,
    draftFields,
    setDesignId,
    setView,
    split,
    setSplit,
    refine,
    setRefine,
    mode,
    setMode,
    measurements,
    setMeasurements,
    count,
    setCount,
    orientation,
    setOrientation,
    people,
    setPeople,
    lighting,
    setLighting,
    toggleStarred,
    dragging,
    setDragging,
    input,
    room,
    photos,
    refs,
    base,
    design,
    shown,
    active,
    before,
    locked,
    me,
    signed,
    update,
    run,
    create,
    upload,
    reference,
    saveStatus,
    imageSettings,
    setImageSettings,
    renameRoom,
    deleteDesign,
    saveSize,
    deleteCurrentRoom,
    deleteAsset,
    generate,
    submitEdit,
    renderFinal,
    drop,
  };
}
export type StudioState = ReturnType<typeof useStudio>;
