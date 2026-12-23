import { useAiRoomView, type Selection } from "../hooks/use-ai-room-view";
import { useReducer, useState } from "react";
import {
  Camera,
  FlipHorizontal2,
  Minus,
  Move,
  Plus,
  RotateCcw,
  RotateCw,
  Ruler,
  Sparkles,
  Trash2,
} from "lucide-react";
import { MathUtils } from "three";
import {
  mirrorAiRoomLayout,
  scaleAiRoomLayout,
  wallLength,
  type AiRoomLayout,
} from "../lib/ai-room-layout";
import {
  initialLayoutDraft,
  reduceLayoutDraft,
  type LayoutDraftAction,
} from "../lib/ai-room-layout-draft";
import { parseDimensions } from "../lib/scale";
import type { RoomGuide } from "../lib/room-guide";

export type PlaceableProduct = { id: string; name: string; dimensions?: string };

const wrapYaw = (yaw: number) => ((((yaw + 180) % 360) + 360) % 360) - 180;
const toMeters = (cm: number | undefined, fallback: number) =>
  cm ? MathUtils.clamp(Math.round(cm) / 100, 0.1, 15) : fallback;

export default function AiRoomLayoutScene({
  layout,
  resultId,
  disabled,
  products,
  onGenerate,
  onSave,
}: {
  layout: AiRoomLayout;
  resultId: string;
  disabled: boolean;
  products: PlaceableProduct[];
  onGenerate: (guide: RoomGuide, placedAssetIds: string[]) => void;
  onSave: (layout: AiRoomLayout) => Promise<void>;
}) {
  const [{ saved, draft, previous }, setDraft] = useReducer(
    reduceLayoutDraft,
    layout,
    initialLayoutDraft,
  );
  if (saved !== layout) setDraft(layout);
  const dirty = draft !== layout;
  const [inferred, setInferred] = useState(true),
    [fixtures, setFixtures] = useState(true),
    [error, setError] = useState(""),
    [editing, setEditing] = useState(false),
    [selection, setSelection] = useState<Selection>(),
    [fov, setFov] = useState(40);
  const [captured, setCaptured] = useState<RoomGuide>();
  const { host, view, zoom, keyboard } = useAiRoomView({
    draft,
    editing,
    inferred,
    fixtures,
    selection,
    fov,
    setSelection,
    setDraft,
    setError,
    setFov,
  });

  const cameras = draft.cameras ?? [];

  return (
    <>
      <div className="room-viewport reconstructed-viewport ai-layout-viewport">
        <div
          ref={host}
          className={`room-render${editing ? " editing" : ""}`}
          role="region"
          tabIndex={0}
          aria-label="AI-estimated 3D room. Drag to orbit, scroll to zoom, or use arrow keys to rotate."
          onKeyDown={keyboard}
        />
        {error ? (
          <p className="room-render-error" role="alert">
            {error}
          </p>
        ) : (
          <>
            <div className="room-camera-controls" role="group" aria-label="AI layout camera">
              <button className="icon-button" aria-label="Zoom in" onClick={() => zoom(0.85)}>
                <Plus size={16} />
              </button>
              <button className="icon-button" aria-label="Zoom out" onClick={() => zoom(1.15)}>
                <Minus size={16} />
              </button>
              <button
                className="icon-button"
                aria-label="Reset AI layout view"
                onClick={() => view.current?.fit()}
              >
                <RotateCcw size={16} />
              </button>
              <button className="button ghost" onClick={() => view.current?.fit(true)}>
                Top view
              </button>
              <button className="button ghost" onClick={() => view.current?.eyeLevel()}>
                Eye level
              </button>
            </div>
            <span className="room-orbit-hint">
              {editing
                ? "Click a box to select it, then drag to move"
                : "Drag to orbit, scroll to zoom. Proportions are estimated."}
            </span>
          </>
        )}
      </div>
      <div className="ai-layout-options">
        <label className="checkbox">
          <input
            type="checkbox"
            checked={inferred}
            onChange={(e) => setInferred(e.target.checked)}
          />
          Show inferred structure
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={fixtures}
            onChange={(e) => setFixtures(e.target.checked)}
          />
          Show fixtures
        </label>
        <label className="ai-layout-lens">
          <span>Field of view {fov}°</span>
          <input
            type="range"
            min={25}
            max={90}
            value={fov}
            onChange={(e) => setFov(Number(e.target.value))}
          />
        </label>
        <span className="room-help">
          Amber surfaces are inferred; colored boxes are placed products.
        </span>
      </div>
      {cameras.length > 0 && (
        <div className="ai-layout-options" role="group" aria-label="Estimated photo viewpoints">
          <span className="room-help">View from photo:</span>
          {cameras.map((cam, index) => (
            <button
              key={cam.photoNumber}
              className="button ghost"
              onClick={() => view.current?.fromPhoto(index)}
            >
              {cam.photoNumber}
            </button>
          ))}
          <span className="room-help">Viewpoints are AI estimates.</span>
        </div>
      )}
      <LayoutEditor
        layout={layout}
        draft={draft}
        setDraft={setDraft}
        canUndo={!!previous}
        editing={editing}
        setEditing={setEditing}
        selection={selection}
        setSelection={setSelection}
        products={products}
        onSave={onSave}
        onSaved={() => setCaptured(undefined)}
      />
      <GuideCapture
        disabled={disabled || !!error}
        dirty={dirty}
        captured={captured}
        onCapture={() => {
          try {
            const image = view.current?.capture();
            if (image)
              setCaptured({ ...image, resultId, showInferred: inferred, showFixtures: fixtures });
          } catch {
            setError("Could not capture this view. Reload and try again.");
          }
        }}
        onGenerate={(guide) =>
          onGenerate(
            guide,
            (layout.products ?? []).map((p) => p.assetId),
          )
        }
      />
      <LayoutEvidence draft={draft} />
    </>
  );
}

type EditorProps = {
  layout: AiRoomLayout;
  draft: AiRoomLayout;
  setDraft: React.Dispatch<LayoutDraftAction>;
  canUndo: boolean;
  editing: boolean;
  setEditing: React.Dispatch<React.SetStateAction<boolean>>;
  selection?: Selection;
  setSelection: React.Dispatch<React.SetStateAction<Selection | undefined>>;
  products: PlaceableProduct[];
  onSave: (layout: AiRoomLayout) => Promise<void>;
  onSaved: () => void;
};
function LayoutEditor({
  layout,
  draft,
  setDraft,
  canUndo,
  editing,
  setEditing,
  selection,
  setSelection,
  products,
  onSave,
  onSaved,
}: EditorProps) {
  const dirty = draft !== layout;
  const [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState(""),
    [scaleWall, setScaleWall] = useState(0),
    [scaleMeters, setScaleMeters] = useState(""),
    [productId, setProductId] = useState("");
  const selected =
    selection &&
    (selection.collection === "fixtures"
      ? draft.fixtures[selection.index]
      : draft.products?.[selection.index]);
  function restoreDraft(target: "undo" | AiRoomLayout) {
    // An index can refer to a different item after restoring removed furniture.
    setSelection(undefined);
    setSaveError("");
    setDraft(target);
  }
  function edit(change: (next: AiRoomLayout) => void) {
    setDraft((current) => {
      const next = structuredClone(current);
      change(next);
      return next;
    });
  }
  function rotate(degrees: number) {
    if (!selection) return;
    edit((next) => {
      const item =
        selection.collection === "fixtures"
          ? next.fixtures[selection.index]
          : next.products?.[selection.index];
      if (item) item.yawDegrees = wrapYaw(item.yawDegrees + degrees);
    });
  }
  function removeSelected() {
    if (!selection) return;
    edit((next) => {
      if (selection.collection === "fixtures") next.fixtures.splice(selection.index, 1);
      else next.products?.splice(selection.index, 1);
    });
    setSelection(undefined);
  }
  const placed = new Set((draft.products ?? []).map((p) => p.assetId));
  const available = products.filter((p) => !placed.has(p.id));
  function addProduct() {
    const product = available.find((p) => p.id === productId) ?? available[0];
    if (!product) return;
    const size = parseDimensions(product.dimensions);
    const xs = draft.footprint.map((p) => p.x),
      zs = draft.footprint.map((p) => p.z);
    edit((next) => {
      next.products = [
        ...(next.products ?? []),
        {
          assetId: product.id,
          label: product.name.slice(0, 120) || "Product",
          x: (Math.min(...xs) + Math.max(...xs)) / 2,
          z: (Math.min(...zs) + Math.max(...zs)) / 2,
          width: toMeters(size?.widthCm, 0.8),
          depth: toMeters(size?.depthCm, 0.8),
          height: toMeters(size?.heightCm, 0.8),
          yawDegrees: 0,
        },
      ];
    });
    setSelection({ collection: "products", index: draft.products?.length ?? 0 });
    setProductId("");
  }
  const currentWall = wallLength(draft, draft.walls[scaleWall]?.edgeIndex ?? 0);
  const targetMeters = Number(scaleMeters);
  async function save() {
    setSaving(true);
    setSaveError("");
    try {
      await onSave(draft);
      onSaved();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Could not save the layout edits.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="ai-layout-edit">
      <div className="room-build-actions">
        <button
          className="button ghost"
          aria-pressed={editing}
          onClick={() => {
            setEditing((v) => !v);
            setSelection(undefined);
          }}
        >
          <Move size={15} /> {editing ? "Done editing" : "Edit layout"}
        </button>
        {editing && (
          <button className="button ghost" onClick={() => setDraft((d) => mirrorAiRoomLayout(d))}>
            <FlipHorizontal2 size={15} /> Mirror left/right
          </button>
        )}
      </div>
      {editing && (
        <>
          {selected ? (
            <div className="room-build-actions" role="group" aria-label="Selected element">
              <span className="room-help">
                <strong>{selected.label}</strong>
              </span>
              <button className="icon-button" aria-label="Rotate left" onClick={() => rotate(-15)}>
                <RotateCcw size={15} />
              </button>
              <button className="icon-button" aria-label="Rotate right" onClick={() => rotate(15)}>
                <RotateCw size={15} />
              </button>
              <button className="icon-button" aria-label="Delete selected" onClick={removeSelected}>
                <Trash2 size={15} />
              </button>
            </div>
          ) : (
            <p className="room-help">Select a fixture or product box in the 3D view to edit it.</p>
          )}
          <div className="room-build-actions">
            <div className="select">
              <select
                aria-label="Product to place"
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                disabled={!available.length}
              >
                {available.length ? (
                  available.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.dimensions ? `, ${p.dimensions}` : ", size unknown"}
                    </option>
                  ))
                ) : (
                  <option value="">No unplaced product references</option>
                )}
              </select>
            </div>
            <button className="button ghost" disabled={!available.length} onClick={addProduct}>
              <Plus size={15} /> Place product
            </button>
          </div>
          <div className="room-build-actions" role="group" aria-label="Calibrate scale">
            <Ruler size={15} />
            <div className="select">
              <select
                aria-label="Wall to measure"
                value={scaleWall}
                onChange={(e) => setScaleWall(Number(e.target.value))}
              >
                {draft.walls.map((wall, i) => (
                  <option key={wall.edgeIndex} value={i}>
                    {wall.label}, now {wallLength(draft, wall.edgeIndex).toFixed(2)} m
                  </option>
                ))}
              </select>
            </div>
            <input
              className="ai-layout-meters"
              type="number"
              min={0.5}
              max={30}
              step={0.01}
              placeholder="Measured m"
              aria-label="Measured wall length in meters"
              value={scaleMeters}
              onChange={(e) => setScaleMeters(e.target.value)}
            />
            <button
              className="button ghost"
              disabled={!(targetMeters > 0) || !currentWall}
              onClick={() => {
                setDraft((d) => scaleAiRoomLayout(d, targetMeters / currentWall));
                setScaleMeters("");
              }}
            >
              Scale room
            </button>
          </div>
          <p className="room-help">
            Measuring one wall rescales the whole estimate. Placed products keep their confirmed
            size, so they show true scale.
          </p>
        </>
      )}
      {dirty && (
        <div className="room-build-actions">
          <button className="button primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save layout edits"}
          </button>
          {canUndo && (
            <button className="button ghost" disabled={saving} onClick={() => restoreDraft("undo")}>
              Undo
            </button>
          )}
          <button className="button ghost" disabled={saving} onClick={() => restoreDraft(layout)}>
            Discard
          </button>
          {saveError && (
            <span className="room-build-error" role="alert">
              {saveError}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function LayoutEvidence({ draft }: { draft: AiRoomLayout }) {
  // Older estimates can use the same label for several fixtures.
  const counts = new Map<string, number>();
  const fixtures = draft.fixtures.map((fixture) => {
    const occurrence = (counts.get(fixture.label) ?? 0) + 1;
    counts.set(fixture.label, occurrence);
    return { fixture, key: `${fixture.label}:${occurrence}` };
  });
  return (
    <div className="ai-layout-explanation">
      <p>{draft.summary}</p>
      <details>
        <summary>Assumptions and photo evidence</summary>
        <ul>
          {[...new Set(draft.assumptions)].map((assumption) => (
            <li key={assumption}>{assumption}</li>
          ))}
        </ul>
        <ul>
          {fixtures.map(({ fixture, key }) => (
            <li key={key}>
              <strong>{fixture.label}</strong> —{" "}
              {fixture.support === "visible"
                ? `visible in photo${fixture.photoNumbers.length === 1 ? "" : "s"} ${fixture.photoNumbers.join(", ")}`
                : "inferred"}
              ; position and size estimated.
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function GuideCapture({
  disabled,
  dirty,
  captured,
  onCapture,
  onGenerate,
}: {
  disabled: boolean;
  dirty: boolean;
  captured?: RoomGuide;
  onCapture: () => void;
  onGenerate: (guide: RoomGuide) => void;
}) {
  return (
    <div className="room-guide-capture">
      <div>
        <h3>Design from this angle</h3>
        <p className="room-help">
          Orbit and zoom, or pick a photo viewpoint or eye level, then capture a clean view. AI uses
          its camera and layout, your original photos for appearance, and your brief and selected
          references. Placed product photos are sent automatically.
        </p>
      </div>
      {captured && (
        <figure>
          <img src={captured.image} alt="Room layout from the selected camera angle" />
          <figcaption>Captured view with AI-estimated geometry</figcaption>
        </figure>
      )}
      <div className="room-build-actions">
        <button className="button" disabled={disabled || dirty} onClick={onCapture}>
          <Camera size={15} /> {captured ? "Retake view" : "Capture this view"}
        </button>
        {captured && (
          <button
            className="button primary"
            disabled={disabled || dirty}
            onClick={() => onGenerate(captured)}
          >
            <Sparkles size={15} /> Generate this view
          </button>
        )}
      </div>
      {dirty ? (
        <p className="room-help">Save or discard layout edits before capturing.</p>
      ) : (
        captured && (
          <p className="room-help">
            Generation uses the captured view above. Retake after changing the camera or visibility.
          </p>
        )
      )}
    </div>
  );
}
