import { roomSurface, type SurfaceBuffers } from "./room-surface";
import type { RecoveredCamera } from "./reconstruction";

// Only one projection batch is in flight. Rapid camera changes replace the
// waiting views instead of queuing work for every camera passed on the way.
export function surfaceProjector(
  points: Float32Array,
  cameras: RecoveredCamera[],
  publish: (index: number, surface: SurfaceBuffers) => void,
) {
  let worker: Worker | undefined;
  let active: number[] = [];
  let waiting: number[] = [];
  function finish(results: SurfaceBuffers[]) {
    active.forEach((index, i) => publish(index, results[i]));
    active = [];
    start();
  }
  function fallback() {
    worker?.terminate();
    worker = undefined;
    finish(active.map((index) => roomSurface(points, cameras[index])));
  }
  function start() {
    if (active.length || !waiting.length) return;
    active = waiting;
    waiting = [];
    if (!worker) return fallback();
    try {
      worker.postMessage(active.map((index) => cameras[index]));
    } catch {
      fallback();
    }
  }
  try {
    worker = new Worker(new URL("./room-surface.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<SurfaceBuffers[]>) => finish(data);
    worker.onmessageerror = fallback;
    worker.onerror = (event) => {
      event.preventDefault();
      fallback();
    };
    // Copy positions only once. The main thread keeps the WebGL attribute.
    worker.postMessage(points);
  } catch {
    fallback();
  }
  return {
    request(indices: number[]) {
      waiting = indices.filter((index) => !active.includes(index));
      start();
    },
    dispose() {
      worker?.terminate();
      waiting = [];
      active = [];
    },
  };
}
