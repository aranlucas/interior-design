import { expect, it } from "vitest";
import { BufferAttribute, Quaternion, Vector3 } from "three";
import type { RecoveredCamera } from "./reconstruction";
import { completeDepth, roomSurface } from "./room-surface";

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

it("uses the upper median of four depths and waits a ring before propagating it", () => {
  const samples = Float32Array.of(0, 1, 0, 0, 9, 0, 0, 0, 2, 4, 0, 0);
  const next = completeDepth(samples, 4, 1);
  expect(next[5]).toBe(4);
  expect(next[6]).toBe(0);
  expect(completeDepth(samples, 4, 2)[6]).toBe(4);
});

it("limits supporting views to nearby gaps while allowing a wider fill in the selected photo", () => {
  // At this focal length, a vertical stripe one metre away projects to the
  // middle column. Four centimetres from it is about nine pixels away.
  const stripe = Array.from({ length: 129 }, (_, i) => [0, i / 128 - 0.5, 1]).flat();
  const pose: RecoveredCamera = {
    assetId: "wall",
    width: 224,
    height: 64,
    fx: 224,
    fy: 64,
    cx: 112,
    cy: 32,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
  };
  const { geometry, supportCount } = roomSurface(
    new BufferAttribute(new Float32Array(stripe), 3),
    new Vector3(),
    new Quaternion(),
    pose,
  );
  const points = geometry.getAttribute("position");
  const faces = geometry.index!.array;
  expect(supportCount).toBeGreaterThan(0);
  expect(supportCount % 3).toBe(0);
  expect(faces.subarray(0, supportCount).some((i) => Math.abs(points.getX(i)) > 0.04)).toBe(false);
  expect(faces.subarray(supportCount).some((i) => Math.abs(points.getX(i)) > 0.04)).toBe(true);
});
