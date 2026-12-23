import { expect, it, vi } from "vitest";
import { surfaceProjector } from "./surface-projector";
import type { RecoveredCamera } from "./reconstruction";

it("keeps the latest camera when worker startup fails during a burst of camera changes", async () => {
  // Reproduce a script load error after the browser has accepted the first request.
  class UnavailableWorker {
    onerror?: (event: Event) => void;
    constructor() {
      queueMicrotask(() => this.onerror?.(new Event("error")));
    }
    postMessage() {}
    terminate() {}
  }
  vi.stubGlobal("Worker", UnavailableWorker);
  const cameras = ["back", "right", "front"].map((assetId): RecoveredCamera => ({
    assetId,
    width: 224,
    height: 64,
    fx: 224,
    fy: 64,
    cx: 112,
    cy: 32,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
  }));
  const finished: number[] = [];
  const projector = surfaceProjector(Float32Array.of(0, 0, 1), cameras, (index) => {
    finished.push(index);
  });
  try {
    projector.request([0]);
    projector.request([1]);
    projector.request([2]);
    await Promise.resolve();
    expect(finished).toContain(2);
    expect(finished).not.toContain(1);
  } finally {
    projector.dispose();
    vi.unstubAllGlobals();
  }
});
