import { memo, useMemo, useRef, useState, type RefObject } from "react";
import { useDesignWindow } from "../hooks/use-design-window";
import { Plus, Star, X } from "lucide-react";
import { accept } from "../lib/studio-client";
import { Strip } from "./studio-controls";
import { Thumbnail } from "./thumbnail";
import { designImage, type HistoryEntry } from "../lib/design-history";
import type { StudioState } from "../hooks/use-studio";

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
  const viewport = useRef<HTMLDivElement>(null);
  return (
    <div className="strips" ref={viewport}>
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
              <Thumbnail roomId={room.id} item={a} />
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
        <DesignStrip
          viewport={viewport}
          roomId={room.id}
          designs={room.designs}
          mediaPrefix={room.mediaPrefix}
          activeId={active?.id}
          locked={locked}
          generating={generating}
          setDesignId={setDesignId}
          setBaseId={setBaseId}
          setView={setView}
          deleteDesign={deleteDesign}
        />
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

// Draft keystrokes update the room frequently but leave its design history unchanged.
const DesignStrip = memo(function DesignStrip({
  viewport,
  roomId,
  designs,
  mediaPrefix,
  activeId,
  locked,
  generating,
  setDesignId,
  setBaseId,
  setView,
  deleteDesign,
}: Pick<
  StudioState,
  "roomId" | "locked" | "generating" | "setDesignId" | "setBaseId" | "setView" | "deleteDesign"
> & {
  viewport: RefObject<HTMLDivElement | null>;
  designs: HistoryEntry[];
  mediaPrefix?: string;
  activeId?: string;
}) {
  const [savedOnly, setSavedOnly] = useState(false);
  const saved = useMemo(() => {
    const indices: number[] = [];
    designs.forEach((d, i) => {
      if (d.starred) indices.push(i);
    });
    return indices;
  }, [designs]);
  if (savedOnly && !saved.length) setSavedOnly(false);
  const count = savedOnly ? saved.length : designs.length;
  const { track, indices, setFocus } = useDesignWindow(viewport, count);
  return (
    <Strip
      label={savedOnly ? "Saved" : "Designs"}
      action={
        saved.length > 0 || savedOnly ? (
          <button
            className="link-button"
            aria-pressed={savedOnly}
            onClick={() => setSavedOnly((v) => !v)}
          >
            {savedOnly ? "Show all" : `Saved ${saved.length}`}
          </button>
        ) : undefined
      }
    >
      <div
        ref={track}
        className="strip-items design-track"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocus(-1);
        }}
        role="list"
        aria-label={savedOnly ? "Saved designs" : "Designs"}
        style={{ width: `calc(${count} * var(--thumb-step) - var(--thumb-gap))` }}
      >
        {indices.map((index, slot) => {
          const i = savedOnly ? saved[index] : index;
          const d = designImage(designs[i], mediaPrefix);
          const number = designs.length - i;
          const skipped = index - (indices[slot - 1] ?? -1) - 1;
          return (
            <div
              className="thumb-wrap"
              key={d.id}
              role="listitem"
              onFocus={() => setFocus(index)}
              aria-posinset={index + 1}
              aria-setsize={count}
              style={
                skipped ? { marginInlineStart: `calc(${skipped} * var(--thumb-step))` } : undefined
              }
            >
              <button
                className="thumb"
                aria-pressed={activeId === d.id}
                disabled={generating}
                aria-label={`Show design ${number}`}
                title={`Design ${number} · ${d.createdAt}`}
                onClick={() => {
                  setDesignId(d.id);
                  setBaseId(d.baseId);
                  setView("design");
                }}
              >
                <Thumbnail roomId={roomId} item={d} />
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
      </div>
    </Strip>
  );
});
