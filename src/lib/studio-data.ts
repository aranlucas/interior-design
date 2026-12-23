import { defaultImageSettings, type ImageSettings } from "./image-settings";
import {
  collectionOptions,
  createTransaction,
  createPacedMutations,
  debounceStrategy,
  type Transaction,
  DbClient,
  type InitialQueryBuilder,
} from "@tanstack/react-db";
import { QueryClient } from "@tanstack/react-query";
import { queryCollectionOptions, type QueryCollectionUtils } from "@tanstack/query-db-collection";
import { createContext, useContext } from "react";
import { roomsOptions, roomOptions, studioKeys } from "./studio-queries";
import { api, json, studioUrls } from "./studio-client";
import { createFormControl } from "react-hook-form";
import type { DesignChange, RoomFields, RoomSummary } from "./types";
import type { StudioRoom } from "./design-history";

export const summariesCollection = collectionOptions("room-summaries", (client) =>
  queryCollectionOptions({
    id: "room-summaries",
    ...roomsOptions(),
    queryClient: client.requireDependency<QueryClient>("queryClient"),
    getKey: (room) => room.id,
  }),
);
export const roomCollection = (id: string) =>
  collectionOptions(`room:${id}`, (client) =>
    queryCollectionOptions({
      id: `room:${id}`,
      ...roomOptions(id),
      queryClient: client.requireDependency<QueryClient>("queryClient"),
      getKey: (room) => room.id,
    }),
  );
export const studioRoomsQuery = {
  queryKey: ["studio", "ordered-room-summaries"] as const,
  query: (q: InitialQueryBuilder) =>
    q.from({ room: summariesCollection }).orderBy(({ room }) => room.createdAt, "desc"),
};
export const studioRoomQuery = (id: string) => ({
  queryKey: ["studio", "selected-room", id] as const,
  query: (q: InitialQueryBuilder) => q.from({ room: roomCollection(id) }).findOne(),
});
export type RoomDraft = Pick<StudioRoom, "notes" | "style"> & {
  imageSettings: ImageSettings;
  status: "Saving…" | "Saved" | "";
};

function applyDesignChange(designs: StudioRoom["designs"], change: DesignChange) {
  if ("deletedDesignId" in change) return designs.filter((d) => d.id !== change.deletedDesignId);
  return designs.map((d) => (d.id === change.designId ? { ...d, starred: change.starred } : d));
}

export function createStudioData(queryClient: QueryClient) {
  const db = new DbClient({ queryClient });
  // Select the schema-free overload explicitly. TypeScript 7.1 otherwise infers never for rows.
  const summaries = db.collection<RoomSummary, string, QueryCollectionUtils<RoomSummary, string>>(
    summariesCollection,
  );
  const getRoom = (id: string) =>
    db.collection<StudioRoom, string, QueryCollectionUtils<StudioRoom, string>>(roomCollection(id));
  const forms = new Map<
    string,
    ReturnType<typeof createFormControl<RoomDraft>> & { revision: number }
  >();
  function draftForm(room: Pick<StudioRoom, "id" | "notes" | "style" | "imageSettings">) {
    let form = forms.get(room.id);
    if (!form) {
      form = {
        ...createFormControl<RoomDraft>({
          defaultValues: {
            notes: room.notes,
            style: room.style,
            imageSettings: room.imageSettings ?? defaultImageSettings,
            status: "",
          },
        }),
        revision: 0,
      };
      forms.set(room.id, form);
    }
    return form;
  }
  const watching = { current: undefined as string | undefined };
  async function change(task: () => Promise<unknown>, optimistic: () => void) {
    // The task must write confirmed server data before the optimistic layer is removed.
    const tx = createTransaction({ mutationFn: task });
    tx.mutate(optimistic);
    await tx.when("settled");
  }
  async function changeDesign(id: string, request: DesignChange) {
    const collection = getRoom(id);
    await change(
      async () => {
        const result = await api<DesignChange>(
          studioUrls.roomChanges,
          "deletedDesignId" in request
            ? { ...json({ roomId: id, designId: request.deletedDesignId }), method: "DELETE" }
            : { ...json({ roomId: id, ...request }), method: "PUT" },
        );
        // The optimistic collection still shows the pre-request history. A
        // generation can finish in the meantime and update the confirmed query.
        const current = queryClient.getQueryData<StudioRoom[]>(studioKeys.room(id))?.[0];
        if (current)
          await collection.utils.writeUpdate({
            id,
            designs: applyDesignChange(current.designs, result),
          });
      },
      () =>
        collection.update(id, (row) => {
          row.designs = applyDesignChange(row.designs, request);
        }),
    );
  }
  async function update(room: StudioRoom | RoomFields) {
    const collection = getRoom(room.id);
    if ("designs" in room) await collection.utils.writeUpsert(room);
    else {
      if (!collection.has(room.id)) return;
      await collection.utils.writeUpdate(room);
    }
    await summaries.utils.writeUpsert({
      id: room.id,
      name: room.name,
      type: room.type,
      createdAt: room.createdAt,
    });
  }
  const tails = new Map<string, Promise<unknown>>();
  function persist<T>(id: string, task: () => Promise<T>): Promise<T> {
    const next = (tails.get(id) ?? Promise.resolve()).then(task, task);
    tails.set(
      id,
      next.catch(() => {}),
    );
    return next;
  }
  type Draft = Pick<StudioRoom, "notes" | "style" | "imageSettings">;
  const pacers = new Map<
    string,
    {
      mutate: (draft: Draft) => Transaction<StudioRoom>;
      latest?: Transaction<StudioRoom>;
    }
  >();
  function saveDraft(id: string, draft: Draft) {
    const rooms = getRoom(id);
    let pacer = pacers.get(id);
    if (!pacer) {
      pacer = {
        mutate: createPacedMutations<Draft, StudioRoom>({
          strategy: debounceStrategy({ wait: 500 }),
          onMutate: (value) => {
            if (rooms.has(id))
              rooms.update(id, (row) => {
                Object.assign(row, value);
              });
          },
          mutationFn: ({ transaction }) =>
            persist(id, async () => {
              // A delayed receipt must not recreate a room deleted in the meantime.
              if (!rooms.has(id)) return;
              const value = transaction.mutations[0]?.modified;
              if (!value) return;
              const { notes, style, imageSettings } = await api<Draft>(
                `${studioUrls.rooms}?draftOnly=1`,
                {
                  ...json({
                    roomId: id,
                    notes: value.notes,
                    style: value.style,
                    imageSettings: value.imageSettings,
                  }),
                  method: "PUT",
                },
              );
              // A design can finish while the save is in flight. Only confirm the draft fields.
              if (rooms.has(id)) await rooms.utils.writeUpdate({ id, notes, style, imageSettings });
            }),
        }),
      };
      pacers.set(id, pacer);
    }
    const tx = pacer.mutate(draft);
    pacer.latest = tx;
    return tx;
  }
  async function runRoom<T>(id: string, task: () => Promise<T>) {
    // Let admitted saves settle before rename/delete. A failed save rolls back
    // but must not prevent a subsequent explicit operation from proceeding.
    await pacers
      .get(id)
      ?.latest?.when("settled")
      .catch(() => {});
    return persist(id, task);
  }
  return {
    db,
    summaries,
    getRoom,
    change,
    changeDesign,
    update,
    saveDraft,
    runRoom,
    draftForm,
    watching,
  };
}

// The browser already has these collections. Replaying snapshots on navigation
// would copy and reapply every room previously opened in this tab.
export function studioHydration(data: StudioData) {
  return typeof window === "undefined" ? data.db.dehydrate() : { collections: [] };
}

export async function preloadStudio(
  queryClient: QueryClient,
  data: StudioData,
  initial: { session: import("./studio-client").Session; rooms: RoomSummary[] },
) {
  queryClient.setQueryData(studioKeys.session(), initial.session);
  if (initial.session.user) {
    queryClient.setQueryData(studioKeys.rooms(), initial.rooms);
    await data.db.preloadLiveQuery(studioRoomsQuery);
  }
  return studioHydration(data);
}
export type StudioData = ReturnType<typeof createStudioData>;
export const StudioDataContext = createContext<StudioData | null>(null);
export function useStudioData() {
  const data = useContext(StudioDataContext);
  if (!data) throw new Error("Studio data provider missing");
  return data;
}

export async function preloadRoom(queryClient: QueryClient, data: StudioData, id: string) {
  await queryClient.ensureQueryData(roomOptions(id));
  await data.db.preloadLiveQuery(studioRoomQuery(id));
  return studioHydration(data);
}
