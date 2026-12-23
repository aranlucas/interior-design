import { createFileRoute } from "@tanstack/react-router";
import { requireUser, sameOrigin } from "../../lib/auth.server";
import { rooms, createRoom, deleteRoom } from "../../lib/storage.server";
import { changeOnly, handle } from "../../lib/http.server";
import {
  updateRoom,
  deleteDesign,
  attachAsset,
  deleteAsset,
  previewBytes,
} from "../../lib/room-actions.server";
import { roomInput, roomName, roomDelete, uuid } from "../../lib/validation";
import type { Asset } from "../../lib/types";
import { cancelRoomReconstruction } from "../../lib/reconstruction.server";
/** Lens metadata the browser read before compression stripped EXIF; ignored if implausible. */
function focal35(value: FormDataEntryValue | null) {
  const focal = Number(value);
  return Number.isInteger(focal) && focal >= 8 && focal <= 400 ? { focal35: focal } : {};
}
export const Route = createFileRoute("/api/rooms")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handle(async () =>
          Response.json(await rooms((await requireUser(request)).sub), {
            headers: { "Cache-Control": "no-store" },
          }),
        ),
      POST: ({ request }) =>
        handle(async () => {
          sameOrigin(request);
          const u = await requireUser(request);
          const input = roomInput.parse(await request.json());
          const room = createRoom(u.sub, (names) => ({
            id: crypto.randomUUID(),
            name: input.name || roomName(input.type, names),
            type: input.type,
            notes: "",
            style: "Warm minimalism",
            assets: [],
            designs: [],
            createdAt: new Date().toISOString(),
          }));
          return Response.json(room);
        }),
      PATCH: ({ request }) =>
        handle(async () => {
          sameOrigin(request);
          const u = await requireUser(request);
          const data = await request.formData();
          const id = uuid.parse(data.get("roomId"));
          const file = data.get("file");
          if (
            !(file instanceof File) ||
            !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
            file.size > 2_500_000 ||
            !file.size
          )
            throw new Error("Upload a JPG, PNG or WebP smaller than 2.5 MB.");
          const kind = String(data.get("kind"));
          if (!["room", "product", "inspiration"].includes(kind))
            throw new Error("Invalid reference type");
          const room = await attachAsset(
            u.sub,
            id,
            {
              name: String(data.get("name") || file.name).slice(0, 120),
              kind: kind as Asset["kind"],
              dimensions: String(data.get("dimensions") || "").slice(0, 200),
              url: safeUrl(String(data.get("url") || "")),
              notes: String(data.get("notes") || "").slice(0, 1000),
              ...(kind === "room" && focal35(data.get("focal35"))),
            },
            new Uint8Array(await file.arrayBuffer()),
            file.type,
            data.has("preview") ? await previewBytes(data.get("preview")) : undefined,
            changeOnly(request),
          );
          return Response.json(room);
        }),
      PUT: ({ request }) =>
        handle(async () => {
          sameOrigin(request);
          const u = await requireUser(request);
          const params = new URL(request.url).searchParams;
          const reply =
            params.get("draftOnly") === "1"
              ? "draft"
              : params.get("changeOnly") === "1"
                ? "change"
                : "room";
          return Response.json(await updateRoom(u.sub, await request.json(), reply));
        }),
      DELETE: ({ request }) =>
        handle(async () => {
          sameOrigin(request);
          const u = await requireUser(request);
          const { roomId, assetId, designId } = roomDelete.parse(await request.json());
          if (designId)
            return Response.json(await deleteDesign(u.sub, roomId, designId, changeOnly(request)));
          if (assetId === undefined) {
            cancelRoomReconstruction(u.sub, roomId);
            if (!(await deleteRoom(u.sub, roomId)))
              throw new Response("Room not found", { status: 404 });
            return Response.json({ deletedRoomId: roomId });
          }
          const room = await deleteAsset(u.sub, roomId, assetId, changeOnly(request));
          return Response.json(room);
        }),
    },
  },
});
function safeUrl(value: string) {
  if (!value) return "";
  const u = new URL(value);
  if (!["https:", "http:"].includes(u.protocol))
    throw new Error("Use an HTTP or HTTPS source link.");
  return u.href.slice(0, 2000);
}
