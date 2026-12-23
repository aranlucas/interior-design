import { expect, it } from "vitest";
import { completeDepth } from "./room-surface";

it("fills an isolated hole on a flat wall without moving a nearer object", () => {
  const wall = Float32Array.of(4, 4, 4, 4, 0, 4, 4, 4, 1);
  const filled = completeDepth(wall, 3, 1);
  expect(filled[4]).toBe(4);
  expect(filled[8]).toBe(1);
  expect(wall[4]).toBe(0);
});

it("does not wrap samples across a photo edge or extend a surface beyond the fill radius", () => {
  const edge = Float32Array.of(0, 0, 5, 0, 0, 5, 0, 0, 5);
  const filled = completeDepth(edge, 3, 1);
  expect(filled[3]).toBe(0);
  expect(filled[4]).toBe(5);
});
