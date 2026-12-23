import { memo, useState } from "react";
import { Plus, Star, X } from "lucide-react";
import { accept } from "../lib/studio-client";
import { Strip } from "./studio-controls";
import { Thumbnail } from "./thumbnail";
import type { Design } from "../lib/types";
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
          roomId={room.id}
          designs={room.designs}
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
  roomId,
  designs,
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
  designs: Design[];
  activeId?: string;
}) {
  const [savedOnly, setSavedOnly] = useState(false);
  const starredCount = designs.filter((d) => d.starred).length;
  if (savedOnly && starredCount === 0) setSavedOnly(false);
  return (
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
      {designs.map((d, i) => {
        if (savedOnly && !d.starred) return null;
        const number = designs.length - i;
        return (
          <div className="thumb-wrap" key={d.id}>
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
    </Strip>
  );
});
