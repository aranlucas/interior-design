import { studioKeys } from "../lib/studio-queries";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Plus, Star, X } from "lucide-react";
import { assetUrl, type Room } from "../lib/types";
import { accept, api, makePreview, studioUrls } from "../lib/studio-client";
import { Strip } from "./studio-controls";
import type { StudioState } from "../hooks/use-studio";
/**
 * Give each design a small stored preview, one at a time. A design's full PNG can be many MB;
 * after this one-time download (usually already cached by the stage), the strip loads ~50 KB.
 */
function useDesignPreviews(room: Room) {
  const client = useQueryClient();
  const [attempted, setAttempted] = useState<Set<string>>(() => new Set());
  const next = room.designs.find((design) => !design.previewKey && !attempted.has(design.id));
  const { mutate } = useMutation({
    mutationFn: async ({ id, key, signal }: { id: string; key: string; signal: AbortSignal }) => {
      const response = await fetch(assetUrl(key), { signal });
      if (!response.ok) throw new Error("Could not load the design preview.");
      const data = new FormData();
      data.set("roomId", room.id);
      data.set("designId", id);
      data.set("preview", await makePreview(await response.blob()), "preview.jpeg");
      signal.throwIfAborted();
      return api<Room>(studioUrls.designPreview, { method: "POST", body: data, signal });
    },
    onSuccess: (updated) => {
      return client.invalidateQueries({ queryKey: studioKeys.room(updated.id) });
    },
    onSettled: (_data, _error, { id, signal }) => {
      if (!signal.aborted) setAttempted((previous) => new Set(previous).add(id));
    },
  });
  const id = next?.id,
    key = next?.key;
  useEffect(() => {
    if (!id || !key) return;
    const controller = new AbortController();
    mutate({ id, key, signal: controller.signal });
    return () => controller.abort();
  }, [id, key, mutate]);
}
export function Filmstrips({ state }: { state: StudioState }) {
  const {
    photos,
    shown,
    base,
    design,
    locked,
    setBaseId,
    setDesignId,
    setView,
    deleteAsset,
    deleteDesign,
    input,
    active,
    generating,
    upload,
  } = state;
  const room = state.room!;
  useDesignPreviews(room);
  const [savedOnly, setSavedOnly] = useState(false);
  const starredCount = room.designs.filter((d) => d.starred).length;
  if (savedOnly && starredCount === 0) setSavedOnly(false);
  return (
    <div className="strips">
      <Strip label="Photos">
        {photos.map((a) => (
          <div className="thumb-wrap" key={a.id}>
            <button
              className="thumb"
              aria-pressed={
                (shown === "photo" && base?.id === a.id) ||
                ((shown === "design" || shown === "compare") && !!design && design.baseId === a.id)
              }
              disabled={locked}
              aria-label={`Show ${a.name}`}
              onClick={() => {
                setBaseId(a.id);
                setDesignId("");
                setView("photo");
              }}
            >
              <img src={assetUrl(a.key)} alt="" loading="lazy" decoding="async" />
            </button>
            <button
              className="thumb-delete"
              aria-label={`Delete photo ${a.name}`}
              title="Delete photo"
              disabled={locked}
              onClick={() => void deleteAsset(a)}
            >
              <X size={12} aria-hidden="true" />
              <span className="thumb-delete-label">Delete</span>
            </button>
          </div>
        ))}
        <button
          className="thumb add"
          disabled={locked}
          aria-label="Add photos"
          title="Add photos"
          onClick={() => input.current?.click()}
        >
          <Plus size={18} />
        </button>
      </Strip>
      {room.designs.length > 0 && (
        <Strip
          label={savedOnly ? "Saved" : "Designs"}
          action={
            starredCount > 0 || savedOnly ? (
              <button
                className="link-button"
                aria-pressed={savedOnly}
                onClick={() => setSavedOnly((v) => !v)}
              >
                {savedOnly ? "Show all" : `Saved ${starredCount}`}
              </button>
            ) : undefined
          }
        >
          {room.designs.map((d, i) => {
            if (savedOnly && !d.starred) return null;
            const number = room.designs.length - i;
            return (
              <div className="thumb-wrap" key={d.id}>
                <button
                  className="thumb"
                  aria-pressed={active?.id === d.id}
                  disabled={generating}
                  aria-label={`Show design ${number}`}
                  title={`Design ${number} · ${d.createdAt}`}
                  onClick={() => {
                    setDesignId(d.id);
                    setBaseId(d.baseId);
                    setView("design");
                  }}
                >
                  <img
                    src={assetUrl(d.previewKey ?? d.key)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                </button>
                {d.starred && (
                  <span className="thumb-star" aria-label="Saved design">
                    <Star size={11} />
                  </span>
                )}
                <button
                  className="thumb-delete"
                  disabled={locked}
                  aria-label={`Delete design ${number}`}
                  title="Delete design"
                  onClick={() => void deleteDesign(d.id)}
                >
                  <X size={12} aria-hidden="true" />
                  <span className="thumb-delete-label">Delete</span>
                </button>
              </div>
            );
          })}
        </Strip>
      )}
      <input
        hidden
        ref={input}
        type="file"
        accept={accept}
        multiple
        onChange={(e) => {
          void upload(e.target.files, "room");
          e.target.value = "";
        }}
      />
    </div>
  );
}
