import { useHydrated } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import {
  Brush,
  Clapperboard,
  Download,
  ImagePlus,
  LoaderCircle,
  MoveHorizontal,
  Sparkles,
  Star,
} from "lucide-react";
import { assetUrl } from "../lib/types";
import { stepPhoto } from "../lib/photo-nav";
import { modes, type View } from "../lib/studio-client";
import { Filmstrips } from "./filmstrips";
import { DesignEditor } from "./design-editor";
import { CompareVideo } from "./compare-video";
import type { StudioState } from "../hooks/use-studio";
import { useReconstruction } from "../hooks/use-reconstruction";
const RoomPreview = lazy(() => import("./room-preview"));
/** Fetch the stored prompt only when opened; it is too large to keep in room data. */
function DesignPrompt({ promptKey }: { promptKey: string }) {
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  return (
    <details
      onToggle={(e) => {
        if (!e.currentTarget.open || text !== undefined) return;
        fetch(assetUrl(promptKey))
          .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
          .then((value) => {
            setText(value);
            setFailed(false);
          })
          .catch(() => setFailed(true));
      }}
    >
      <summary>Prompt sent to the image model</summary>
      <pre className="design-prompt">
        {failed ? "The saved prompt could not be loaded." : (text ?? "Loading…")}
      </pre>
    </details>
  );
}

const modeLabel = (mode?: string) =>
  mode === "final"
    ? "Final render"
    : (modes.find((m) => m.id === mode)?.label ??
      (mode ? mode[0].toUpperCase() + mode.slice(1) : "Redesign"));
const qualityLabel = (quality: string) =>
  quality === "xhigh" ? "Extra high" : quality[0].toUpperCase() + quality.slice(1);
const createdFormat: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};
const serverDateFormat = new Intl.DateTimeFormat("en-US", { ...createdFormat, timeZone: "UTC" });
const localDateFormat = new Intl.DateTimeFormat(undefined, createdFormat);
function formatCreated(iso: string, hydrated: boolean) {
  const time = Date.parse(iso);
  return Number.isFinite(time)
    ? (hydrated ? localDateFormat : serverDateFormat).format(time)
    : "Invalid Date";
}

export function StudioStage({ state }: { state: StudioState }) {
  const { generating, dragging, setDragging, photos, design, shown, active, before, count, drop } =
    state;
  const room = state.room!;
  const [editing, setEditing] = useState(false);
  const [video, setVideo] = useState(false);
  const [roomOpened, setRoomOpened] = useState(false);
  const comparisonKey = design?.guide?.key || before?.key;
  usePhotoShortcuts(state, editing || video);
  return (
    <section className="stage">
      <StageTabs
        state={state}
        comparisonKey={comparisonKey}
        onSelect={(view) => {
          if (view === "room") setRoomOpened(true);
          state.setView(view);
        }}
      />
      <div
        className={`canvas${shown === "room" && photos.length ? " room-canvas" : ""}${dragging ? " dragging" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        {/* Keep unsaved layout edits and the camera when switching away after first use. */}
        {roomOpened && photos.length > 0 && (
          <div hidden={shown !== "room"} style={{ width: "100%" }}>
            <RoomPanel state={state} />
          </div>
        )}
        <StageImage state={state} comparisonKey={comparisonKey} />
        <DesignActions
          state={state}
          comparisonKey={comparisonKey}
          onEdit={() => setEditing(true)}
          onVideo={() => setVideo(true)}
        />
        {generating && (
          <div className="overlay" role="status" aria-live="polite">
            <LoaderCircle className="spin" size={22} />
            <p>Generating…</p>
            <small>
              {count > 1
                ? `${count} designs, generated one at a time. Larger batches may take several minutes.`
                : "This can take a few minutes."}
            </small>
          </div>
        )}
        {shown === "design" && <DesignTags active={active} />}
      </div>
      {editing && active && (
        <DesignEditor
          key={active.key}
          state={state}
          design={active}
          onClose={() => setEditing(false)}
        />
      )}
      {video && active && comparisonKey && (
        <CompareVideo
          design={active}
          beforeKey={comparisonKey}
          roomName={room.name}
          onClose={() => setVideo(false)}
        />
      )}
      <DesignDetails active={active} />
      <Filmstrips state={state} />
    </section>
  );
}

// Start the room queries on the first 3D click, alongside the controls bundle.
function RoomPanel({ state }: { state: StudioState }) {
  const reconstruction = useReconstruction(state);
  return (
    <Suspense
      fallback={
        <div className="dropzone" role="status">
          <LoaderCircle className="spin" size={22} />
          Loading 3D room…
        </div>
      }
    >
      <RoomPreview state={state} reconstruction={reconstruction} />
    </Suspense>
  );
}

function usePhotoShortcuts(state: StudioState, dialogOpen: boolean) {
  const { shown, modal, sizeAsset, locked, photos, base, setBaseId, setDesignId, setView } = state;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shown === "room") return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (dialogOpen || modal || sizeAsset || locked) return;
      const el = e.target;
      if (
        el instanceof HTMLElement &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      )
        return;
      const next = stepPhoto(photos, base?.id || "", e.key === "ArrowRight" ? 1 : -1);
      if (!next) return;
      e.preventDefault();
      setBaseId(next.id);
      setDesignId("");
      setView("photo");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [photos, base, modal, sizeAsset, locked, shown, dialogOpen, setBaseId, setDesignId, setView]);
}

function StageTabs({
  state,
  comparisonKey,
  onSelect,
}: {
  state: StudioState;
  comparisonKey?: string;
  onSelect: (view: View) => void;
}) {
  const { photos, room, design, shown } = state;
  if (!room) return null;
  return (
    <div className="stage-bar">
      {photos.length > 0 || room.designs.length > 0 ? (
        <div className="tabs" role="group" aria-label="View">
          {(["photo", "room", ...(design ? (["design", "compare"] as const) : [])] as const).map(
            (v) => (
              <button
                key={v}
                aria-pressed={shown === v}
                disabled={v === "compare" && !comparisonKey}
                onClick={() => onSelect(v)}
              >
                {v === "photo"
                  ? "Photo"
                  : v === "room"
                    ? "3D room"
                    : v === "design"
                      ? "Design"
                      : "Compare"}
              </button>
            ),
          )}
        </div>
      ) : (
        <span className="stage-count">
          {photos.length
            ? `${photos.length} photo${photos.length > 1 ? "s" : ""}`
            : "No photos yet"}
        </span>
      )}
      {(photos.length > 0 || room.designs.length > 0) && (
        <span className="stage-count hide-sm">
          {photos.length} photo{photos.length === 1 ? "" : "s"}, {room.designs.length} design
          {room.designs.length === 1 ? "" : "s"}
        </span>
      )}
    </div>
  );
}

function DesignDetails({ active }: Pick<StudioState, "active">) {
  const hydrated = useHydrated();
  return (
    <>
      {active && (
        <dl className="title-block" aria-label="Design details">
          <div>
            <dt>Mode</dt>
            <dd>{modeLabel(active.mode)}</dd>
          </div>
          {active.generation && (
            <>
              <div>
                <dt>Quality</dt>
                <dd>{qualityLabel(active.generation.quality)}</dd>
              </div>
              <div>
                <dt>Size</dt>
                <dd className="num">{active.generation.size.replace("x", " × ")}</dd>
              </div>
            </>
          )}
          <div>
            <dt>Created</dt>
            <dd className="num">
              <time dateTime={active.createdAt}>{formatCreated(active.createdAt, hydrated)}</time>
            </dd>
          </div>
        </dl>
      )}
      {(active?.guide || active?.plan || active?.generation) && (
        <div className="stage-meta">
          {active?.guide && (
            <details className="design-guide-evidence">
              <summary>3D guide and source evidence</summary>
              <div>
                <a href={assetUrl(active.guide.key)} target="_blank" rel="noreferrer">
                  <img
                    src={assetUrl(active.guide.key)}
                    alt="Saved 3D camera guide"
                    loading="lazy"
                  />
                </a>
                <p>
                  Guided by AI layout {active.guide.resultId}. Geometry and unseen areas are
                  estimates. {active.guide.photoIds.length} original photos supplied appearance
                  evidence; {active.guide.assetIds.length} selected references. Style:{" "}
                  {active.guide.style}.
                </p>
                <p>
                  Brief:{" "}
                  {active.prompt ||
                    "Create a cohesive, comfortable, thoughtfully furnished interior."}
                </p>
                <a
                  className="link-button"
                  href={assetUrl(active.guide.layoutKey)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Inspect saved architectural constraints
                </a>
              </div>
            </details>
          )}
          {active?.plan && (
            <details className="plan">
              <summary>Layout plan</summary>
              <p>{active.plan}</p>
            </details>
          )}
          {active?.generation && (
            <details className="design-details">
              <summary>Model and cost</summary>
              <p>{active.generation.model}</p>
              {active.generation.outputTokens !== undefined && (
                <p>
                  {active.generation.outputTokens.toLocaleString()} output tokens
                  {active.generation.outputCostUsd !== undefined &&
                    `, $${active.generation.outputCostUsd.toFixed(4)} image output`}
                  . Input tokens are billed separately.
                </p>
              )}
              {active.promptKey && (
                <DesignPrompt key={active.promptKey} promptKey={active.promptKey} />
              )}
            </details>
          )}
        </div>
      )}
    </>
  );
}

function DesignActions({
  state,
  comparisonKey,
  onEdit,
  onVideo,
}: {
  state: StudioState;
  comparisonKey?: string;
  onEdit: () => void;
  onVideo: () => void;
}) {
  const { active, locked, toggleStarred, room } = state;
  if (!room || !active) return null;
  return (
    <span className="stage-actions" role="toolbar" aria-label="Design actions">
      <button
        className="icon-button"
        aria-label="Brush edit this design"
        title="Brush edit"
        disabled={locked}
        onClick={onEdit}
      >
        <Brush size={16} />
      </button>
      {active.mode !== "final" && active.generation?.quality !== "max" && (
        <button
          className="icon-button"
          aria-label="Render final at maximum detail"
          title="Render final · max quality, same design"
          disabled={locked || !state.session?.generationConfigured}
          onClick={() => void state.renderFinal(active)}
        >
          <Sparkles size={16} />
        </button>
      )}
      {comparisonKey && (
        <button
          className="icon-button"
          aria-label="Export before/after video"
          title="Before/after video"
          disabled={locked}
          onClick={onVideo}
        >
          <Clapperboard size={16} />
        </button>
      )}
      <button
        className="icon-button"
        aria-pressed={!!active.starred}
        aria-label={active.starred ? `Unsave ${active.mode || "this"} design` : "Save design"}
        title={active.starred ? "Unsave design" : "Save design"}
        disabled={locked}
        onClick={() => void toggleStarred(active.id)}
      >
        <Star size={16} className={active.starred ? "star-on" : undefined} />
      </button>
      <a
        className="icon-button"
        href={assetUrl(active.key)}
        download={`${room.name}-roomform.png`}
        aria-label="Download design"
        title="Download"
      >
        <Download size={16} />
      </a>
    </span>
  );
}

function StageImage({ state, comparisonKey }: { state: StudioState; comparisonKey?: string }) {
  const { shown, photos, design, active, base, locked, input } = state;
  const [split, setSplit] = useState(50);
  if (shown === "room" && photos.length) return null;
  if (shown === "compare" && design && comparisonKey)
    return (
      <>
        <img
          src={assetUrl(comparisonKey)}
          alt={design.guide ? "Captured 3D guide" : "Original photo"}
        />
        <div className="after" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
          <img src={assetUrl(design.key)} alt="Design" />
        </div>
        <div className="split-line" style={{ left: `${split}%` }}>
          <span>
            <MoveHorizontal size={16} />
          </span>
        </div>
        <input
          className="split-input"
          type="range"
          min="0"
          max="100"
          value={split}
          aria-label={design.guide ? "Compare 3D guide and design" : "Compare original and design"}
          onChange={(e) => setSplit(Number(e.target.value))}
        />
        <span className="tag left">{design.guide ? "3D guide" : "Before"}</span>
        <span className="tag right">After</span>
      </>
    );
  if (active) return <img src={assetUrl(active.key)} alt="Design" fetchPriority="high" />;
  if (base) return <img src={assetUrl(base.key)} alt={base.name} fetchPriority="high" />;
  return (
    <div className="dropzone">
      <ImagePlus size={28} strokeWidth={1.5} />
      <p>Drop room photos here</p>
      <button className="button" disabled={locked} onClick={() => input.current?.click()}>
        Choose photos
      </button>
      <small className="muted">JPG, PNG or WebP, up to 25 MB each</small>
    </div>
  );
}

function DesignTags({ active }: Pick<StudioState, "active">) {
  return (
    <>
      {active?.mode === "freestyle" && <span className="tag right">Freestyle, no input photo</span>}
      {active?.inferred && <span className="tag right">AI finish with inferred areas</span>}
      {active?.guide && <span className="tag right">Guided by 3D layout, geometry estimated</span>}
    </>
  );
}
