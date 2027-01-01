import type { ReconstructionJob } from "../lib/types";
import { lazy, Suspense, useState } from "react";
import { Box, Cloud, Download, ImagePlus, LoaderCircle, Sparkles } from "lucide-react";
import type { StudioState } from "../hooks/use-studio";
import type { useReconstruction } from "../hooks/use-reconstruction";
import { guideReferences } from "../lib/room-guide";
import { reconstructionIsCurrent } from "../lib/reconstruction";
import { PhotoMatcher } from "./photo-matcher";
const ReconstructedRoomScene = lazy(() => import("./reconstructed-room-scene"));
const AiRoomLayoutScene = lazy(() => import("./ai-room-layout-scene"));
const ManualRoomPreview = lazy(() => import("./manual-room-preview"));

export default function RoomPreview({
  state,
  reconstruction,
}: Pick<PreviewProps, "state" | "reconstruction">) {
  const { scene, build, job } = reconstruction;
  const [manual, setManual] = useState(false);
  const busy = job?.status === "running" || build.isPending;
  const result = job?.result;
  const outdated = result && !reconstructionIsCurrent(result, state.photos);
  const aiResult = scene.data?.kind === "ai-layout" && scene.data.layout;
  return (
    <div className="room-preview">
      <div className="room-preview-heading">
        <div>
          <h2>Your room in 3D</h2>
          <p>Upload different angles. We’ll work out how they fit together.</p>
        </div>
        <span className={`room-method${aiResult ? " ai" : ""}`}>
          {aiResult
            ? "AI-estimated"
            : result?.kind === "dense"
              ? "Modal · Dense cloud"
              : "Photo reconstruction"}
        </span>
      </div>
      <Suspense
        fallback={
          scene.isLoading ? null : (
            <p className="room-help" role="status">
              Loading saved 3D preview…
            </p>
          )
        }
      >
        <ReconstructionView
          state={state}
          reconstruction={reconstruction}
          busy={busy}
          outdated={!!outdated}
        />
      </Suspense>
      <BuildControls
        state={state}
        reconstruction={reconstruction}
        busy={busy}
        outdated={!!outdated}
        manual={manual}
        toggleManual={() => setManual((open) => !open)}
      />
      {!aiResult && (result || job?.status === "failed") && (
        <div className="room-ai-finish">
          <div>
            <h3>Fill visual gaps with AI</h3>
            <p className="room-help">
              Create a separate finished image from your room photos. Unseen areas are inferred;
              they are not measured geometry.
            </p>
          </div>
          <button
            className="button"
            disabled={state.locked || !state.session?.generationConfigured}
            onClick={() => void state.generate({ fillGaps: true })}
          >
            Create AI finish
          </button>
          {!state.session?.generationConfigured && (
            <p className="room-help">
              AI image generation isn’t configured. The 3D build works independently.
            </p>
          )}
        </div>
      )}
      <p className="room-disclosure">
        {aiResult ? (
          "This is an AI-estimated architectural layout, not a measured reconstruction. Fixture shapes are simplified. Verify dimensions and openings before making fit or renovation decisions."
        ) : (
          <>
            This preview recovers colored points and camera positions from shared photo details.
            Gaps stay visible. It is a partial reconstruction, not a solid room model or a source of
            physical measurements.
          </>
        )}
      </p>
      {manual && (
        <div className="room-manual">
          <Suspense fallback={<p className="room-help">Loading manual layout…</p>}>
            <ManualRoomPreview state={state} />
          </Suspense>
        </div>
      )}
    </div>
  );
}

type PreviewProps = {
  state: StudioState;
  reconstruction: ReturnType<typeof useReconstruction>;
  busy: boolean;
  outdated: boolean;
};
type BuildMode = "classical" | "ai-layout" | "modal";

function ReconstructionView({ state, reconstruction, busy, outdated }: PreviewProps) {
  const { scene, saveLayout, job } = reconstruction;
  const result = job?.result;
  const aiResult = scene.data?.kind === "ai-layout" && scene.data.layout;
  if (aiResult && result)
    return (
      <AiRoomLayoutScene
        key={result.id}
        layout={aiResult}
        resultId={result.id}
        disabled={state.locked || busy || outdated || !state.session?.generationConfigured}
        products={state.refs
          .filter((asset) => asset.kind === "product")
          .map((asset) => ({ id: asset.id, name: asset.name, dimensions: asset.dimensions }))}
        onSave={(layout) => saveLayout.mutateAsync(layout)}
        onGenerate={(roomGuide, placed) =>
          void state.generate({
            roomGuide,
            // Placed products need their photos; keep the client's selection order first.
            assetIds: guideReferences(state.selected, placed, state.refs),
          })
        }
      />
    );
  // Load the renderer in parallel with the point cloud.
  if (scene.data || (scene.isLoading && (result?.kind === "sparse" || result?.kind === "dense")))
    return <ReconstructedRoomScene data={scene.data} photos={state.photos} />;
  return <EmptyReconstruction busy={busy} job={job} />;
}

function EmptyReconstruction({ busy, job }: { busy: boolean; job?: ReconstructionJob }) {
  return (
    <div className="reconstruction-empty">
      {busy ? <LoaderCircle size={30} className="spin" /> : <Box size={36} strokeWidth={1.25} />}
      <h3>{busy ? job?.stage || "Starting room build" : "Build from your room photos"}</h3>
      <p>
        {busy
          ? job?.mode === "ai-layout"
            ? "Estimating architecture and fixed furnishings from your room photos. This may take a few minutes."
            : "Matching shared details and recovering camera positions. This may take several minutes."
          : "Add overlapping photos of the same room, then build. No wall labels or measurements needed."}
      </p>
    </div>
  );
}

function BuildControls({
  state,
  reconstruction,
  busy,
  outdated,
  manual,
  toggleManual,
}: PreviewProps & { manual: boolean; toggleManual: () => void }) {
  const { build, status } = reconstruction;
  const [matching, setMatching] = useState(false);
  const [mode, setMode] = useState<BuildMode>(reconstruction.job?.mode ?? "classical");
  const ready =
    mode === "modal"
      ? status.data?.modalAvailable === true
      : mode === "ai-layout"
        ? status.data?.aiAvailable === true
        : status.data?.available === true;
  return (
    <div className="reconstruction-controls">
      <div className="segmented room-build-method" role="group" aria-label="Reconstruction method">
        <button
          disabled={busy}
          aria-pressed={mode === "classical"}
          onClick={() => setMode("classical")}
        >
          Photo matching
        </button>
        <button disabled={busy} aria-pressed={mode === "modal"} onClick={() => setMode("modal")}>
          <Cloud size={14} /> Modal GPU
        </button>
        <button
          disabled={busy}
          aria-pressed={mode === "ai-layout"}
          onClick={() => setMode("ai-layout")}
        >
          <Sparkles size={13} /> AI-assisted
        </button>
      </div>
      {mode === "modal" && (
        <p className="room-help">
          Build a dense point cloud from 3–12 photos. Take a step between shots and keep most of the
          previous view in frame. This sends your room photos to Modal and uses workspace credits.
          Charges may apply.
        </p>
      )}
      {mode === "ai-layout" && (
        <p className="room-help">
          AI analyzes up to eight room photos to estimate walls, openings, and fixtures. Your photos
          are sent to OpenAI{state.session?.viaZeroRouter ? " through ZeroRouter" : ""}. Proportions
          and unseen structure are inferred.
        </p>
      )}
      <BuildActions
        state={state}
        reconstruction={reconstruction}
        busy={busy}
        ready={ready}
        mode={mode}
      />
      <BuildStatus
        state={state}
        reconstruction={reconstruction}
        busy={busy}
        outdated={outdated}
        mode={mode}
        ready={ready}
      />
      <div className="room-build-actions">
        {mode === "classical" && (
          <button
            className="link-button"
            disabled={state.photos.length < 2 || busy}
            aria-expanded={matching}
            onClick={() => setMatching((v) => !v)}
          >
            {matching ? "Hide photo matching" : "Help match photo details"}
          </button>
        )}
        <button className="link-button" aria-expanded={manual} onClick={toggleManual}>
          {manual ? "Hide manual layout" : "Use a manual layout"}
        </button>
      </div>
      {matching && mode === "classical" && (
        <PhotoMatcher
          photos={state.photos}
          busy={busy}
          onBuild={(matches) => {
            build.reset();
            void build.mutateAsync({ matches, mode: "classical" }).catch(() => {});
          }}
        />
      )}
    </div>
  );
}

function BuildStatus({
  state,
  reconstruction,
  busy,
  outdated,
  mode,
  ready,
}: PreviewProps & { mode: BuildMode; ready: boolean }) {
  const { build, cancel, status, scene, job } = reconstruction;
  const result = job?.result;
  const error = build.error || cancel.error || status.error || scene.error;
  return (
    <>
      <p className="room-build-status" role="status">
        {buildStatusMessage(job, busy, mode, state.photos.length)}
      </p>
      {status.data && !ready && (
        <p className="room-help" role="alert">
          {mode === "modal"
            ? "Modal isn’t configured on this server. Connect a Modal profile or set server credentials."
            : mode === "ai-layout"
              ? "AI-assisted builds aren’t configured on this server yet."
              : "Photo reconstruction isn’t available on this server. You can still use a manual layout below."}
        </p>
      )}
      <ReconstructionWarnings result={result} outdated={outdated} />
      {job?.status === "failed" && (
        <p className="room-build-error" role="alert">
          {job.mode === "ai-layout" &&
          job.error?.includes("Invalid schema") &&
          job.error.includes("Missing 'material'")
            ? "An earlier AI layout request was rejected because its material fields were incomplete. Build the AI room layout again to use the current format."
            : job.error}
        </p>
      )}
      {job?.status === "cancelled" && (
        <p className="room-help">Build cancelled. You can start again whenever you’re ready.</p>
      )}
      {error && (
        <p className="room-build-error" role="alert">
          {error.message}
        </p>
      )}
      {scene.isLoading && (
        <p className="room-help" role="status">
          Loading saved 3D preview…
        </p>
      )}
    </>
  );
}

function BuildActions({
  state,
  reconstruction,
  busy,
  ready,
  mode,
}: Omit<PreviewProps, "outdated"> & { ready: boolean; mode: BuildMode }) {
  const { build, cancel, job } = reconstruction;
  const result = job?.result;
  return (
    <div className="room-build-actions">
      <button
        className="button primary"
        disabled={
          busy ||
          state.busy ||
          !ready ||
          (mode === "modal"
            ? state.photos.length < 3 || state.photos.length > 12
            : state.photos.length < (mode === "ai-layout" ? 1 : 2))
        }
        onClick={() => {
          build.reset();
          void build.mutateAsync({ mode }).catch(() => {});
        }}
      >
        {busy ? <LoaderCircle size={16} className="spin" /> : <Box size={16} />}
        {busy
          ? "Building 3D room…"
          : mode === "modal"
            ? result
              ? "Rebuild on Modal"
              : "Build on Modal"
            : mode === "ai-layout"
              ? "Build AI room layout"
              : result
                ? "Rebuild 3D room"
                : "Build 3D room"}
      </button>
      {busy ? (
        <button
          className="button ghost"
          disabled={cancel.isPending || build.isPending || job?.status !== "running"}
          onClick={() => cancel.mutate()}
        >
          Cancel build
        </button>
      ) : (
        <button
          className="button ghost"
          disabled={state.locked}
          onClick={() => state.input.current?.click()}
        >
          <ImagePlus size={15} />
          Add photos
        </button>
      )}
      {result?.kind === "dense" && (
        <a
          className="button ghost"
          download="room.ply"
          href={`/api/reconstruct?roomId=${state.room!.id}&resultId=${result.id}&format=ply`}
        >
          <Download size={15} /> Download PLY
        </a>
      )}
      <span className="room-help">
        {state.photos.length} room photo{state.photos.length === 1 ? "" : "s"}
      </span>
    </div>
  );
}

function buildStatusMessage(
  job: ReconstructionJob | undefined,
  busy: boolean,
  mode: BuildMode,
  photoCount: number,
) {
  if (busy) return job?.stage || "Starting…";
  if (mode === "modal" && photoCount < 3)
    return "Add at least three photos taken from different positions.";
  if (mode === "modal" && photoCount > 12)
    return "Reduce the room to 12 photos or fewer to use Modal.";
  const result = job?.result;
  if (result?.kind === "ai-layout")
    return `AI-estimated layout from ${result.sourcePhotoIds?.length ?? result.photoIds.length} source photos, ${result.fixtureCount ?? 0} fixtures`;
  if (result?.kind === "dense")
    return `${result.registeredIds.length} of ${result.photoIds.length} photos aligned · ${result.pointCount.toLocaleString()} points${result.pointCount > 200_000 ? " · Preview shows 200,000 points" : ""}`;
  if (result)
    return `${result.registeredIds.length} of ${result.photoIds.length} photos aligned, ${result.pointCount.toLocaleString()} recovered points`;
  if (mode === "ai-layout")
    return photoCount
      ? "Use several views of the same room for a more complete estimate."
      : "Add a room photo to start. Several views work better.";
  return photoCount < 2
    ? "Add at least two overlapping angles to start. More overlapping views work better."
    : "Use photos taken from different positions, with shared details visible in each.";
}

function ReconstructionWarnings({
  result,
  outdated,
}: {
  result?: ReconstructionJob["result"];
  outdated: boolean;
}) {
  return (
    <>
      {outdated && (
        <p className="room-help">
          Photos have changed since this preview was built. Rebuild to include the current photos.
        </p>
      )}
      {result &&
        result.kind !== "ai-layout" &&
        result.registeredIds.length < result.photoIds.length && (
          <p className="room-help">
            Some photos couldn’t be aligned. Add closer angles with more shared details.
          </p>
        )}
      {result && result.components > 1 && (
        <p className="room-help">
          The photos formed separate groups. This preview shows the largest connected group.
        </p>
      )}
    </>
  );
}
