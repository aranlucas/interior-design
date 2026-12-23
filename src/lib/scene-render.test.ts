import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sceneRender } from "./scene-render";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => setTimeout(draw, 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("draws a partial set once even when the last photo never arrives", () => {
  const draw = vi.fn();
  const scene = sceneRender(draw);
  scene.renderPartial();
  vi.advanceTimersByTime(16);
  scene.renderPartial();
  expect(draw).not.toHaveBeenCalled();
  // At 60 Hz allow two frames for the remaining photos and one to draw.
  vi.advanceTimersByTime(34);
  expect(draw).toHaveBeenCalledOnce();
});

it("draws camera input on the next frame without a second draw for pending photos", () => {
  const draw = vi.fn();
  const scene = sceneRender(draw);
  scene.renderPartial();
  scene.render();
  scene.renderPartial();
  vi.advanceTimersByTime(16);
  expect(draw).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(draw).toHaveBeenCalledOnce();
});

it("never renders a disposed scene, even with a pending photo or animation frame", () => {
  const draw = vi.fn();
  const scene = sceneRender(draw);
  scene.renderPartial();
  scene.cancel();
  vi.runAllTimers();
  expect(draw).not.toHaveBeenCalled();
  scene.render();
  scene.cancel();
  vi.runAllTimers();
  expect(draw).not.toHaveBeenCalled();
});
