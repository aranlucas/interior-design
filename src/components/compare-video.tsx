import { useEffect, useRef, useState } from "react";
import { Clapperboard, LoaderCircle } from "lucide-react";
import { Dialog } from "./studio-controls";
import { assetUrl } from "../lib/types";
import type { Design } from "../lib/types";
const SECONDS = 5;
const FPS = 30;
const MAX = 1536;
const TYPES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
const smooth = (t: number) => t * t * (3 - 2 * t);
export function CompareVideo({
  design,
  beforeKey,
  roomName,
  onClose,
}: {
  design: Pick<Design, "id" | "key">;
  beforeKey: string;
  roomName: string;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beforeRef = useRef<HTMLImageElement>(null);
  const afterRef = useRef<HTMLImageElement>(null);
  const recording = useRef<AbortController | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const supported = typeof MediaRecorder !== "undefined";
  function drawFrame(phase: number) {
    const canvas = canvasRef.current;
    const before = beforeRef.current;
    const after = afterRef.current;
    if (!canvas || !before || !after) return;
    const ctx = canvas.getContext("2d")!;
    const alpha =
      phase < 0.4 ? smooth(phase / 0.4) : phase < 0.6 ? 1 : smooth(Math.max(0, (1 - phase) / 0.4));
    ctx.drawImage(before, 0, 0, canvas.width, canvas.height);
    if (alpha > 0) {
      const scale = Math.min(
        canvas.width / after.naturalWidth,
        canvas.height / after.naturalHeight,
      );
      const width = after.naturalWidth * scale;
      const height = after.naturalHeight * scale;
      ctx.globalAlpha = alpha;
      ctx.drawImage(after, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      ctx.globalAlpha = 1;
    }
  }
  useEffect(() => {
    let cancelled = false;
    const before = new Image();
    before.src = assetUrl(beforeKey);
    const after = afterRef.current!;
    void Promise.all([before.decode(), after.decode()])
      .then(() => {
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        beforeRef.current = before;
        const scale = Math.min(1, MAX / Math.max(before.naturalWidth, before.naturalHeight));
        canvas.width = Math.round(before.naturalWidth * scale);
        canvas.height = Math.round(before.naturalHeight * scale);
        drawFrame(0);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load the design images.");
      });
    return () => {
      cancelled = true;
      recording.current?.abort();
    };
  }, [beforeKey, design.key]);

  async function exportVideo() {
    const canvas = canvasRef.current;
    if (!canvas || !ready) return;
    const mime = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    if (!mime) {
      setError("This browser can’t record video. Try Chrome or Firefox.");
      return;
    }
    setBusy(true);
    setError("");
    const controller = new AbortController();
    recording.current = controller;
    let stream: MediaStream | undefined;
    let frame = 0;
    try {
      stream = canvas.captureStream(FPS);
      const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      const chunks: Blob[] = [];
      const blob = await new Promise<Blob>((resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
          once: true,
        });
        recorder.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        recorder.onerror = () => reject(new Error("Could not record the video."));
        recorder.onstop = () => resolve(new Blob(chunks, { type: mime.split(";")[0] }));
        recorder.start();
        const start = performance.now();
        let lastFrame = -1;
        const draw = (t: number) => {
          const elapsed = Math.max(0, t - start);
          const index = Math.floor((elapsed * FPS) / 1000);
          if (index !== lastFrame) {
            drawFrame(Math.min(1, elapsed / (SECONDS * 1000)));
            lastFrame = index;
          }
          if (elapsed < SECONDS * 1000) frame = requestAnimationFrame(draw);
          else recorder.stop();
        };
        frame = requestAnimationFrame(draw);
      });
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${roomName}-before-after.${mime.startsWith("video/mp4") ? "mp4" : "webm"}`;
      a.click();
      // Delay the revoke so the download starts in Safari and Firefox.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      onClose();
    } catch (e) {
      if (!controller.signal.aborted) {
        drawFrame(0);
        setError(e instanceof Error ? e.message : "Could not record the video.");
      }
    } finally {
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      recording.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <Dialog title="Before/after video" busy={busy} onClose={onClose}>
      <p className="muted small">
        A {SECONDS}-second crossfade from before to after and back, recorded right in the browser.
      </p>
      <div className="editor-canvas">
        <div className="video-preview">
          <canvas ref={canvasRef} aria-label="Before and after preview" />
          <img
            ref={afterRef}
            src={assetUrl(design.key)}
            alt=""
            hidden={!ready || busy}
            style={{ animationDuration: `${SECONDS}s` }}
          />
        </div>
        {!ready && <LoaderCircle className="spin" size={22} aria-label="Loading designs" />}
      </div>
      <button
        className="button primary block"
        disabled={busy || !ready || !supported}
        onClick={() => void exportVideo()}
      >
        {busy ? (
          <>
            <LoaderCircle size={16} className="spin" /> Recording…
          </>
        ) : (
          <>
            <Clapperboard size={16} /> Export video
          </>
        )}
      </button>
      {!supported && <p className="hint">Video recording isn’t supported in this browser.</p>}
      {error && (
        <p className="hint" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
