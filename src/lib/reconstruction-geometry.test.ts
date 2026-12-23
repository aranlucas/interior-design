import { Vector3 } from "three";
import { expect, it } from "vitest";
import { reconstructionGeometry } from "./reconstruction-geometry";

it("keeps points, colors and camera poses aligned when skipping a distant outlier", () => {
  const positions: number[] = [];
  const colors: number[] = [];
  // Two equal clusters span the room. A bad match in the middle should have no effect.
  for (let i = 0; i < 50; i++) {
    positions.push(2, 1, 4);
    colors.push(255, 0, 0);
  }
  positions.push(1000, 1, 4);
  colors.push(0, 255, 0);
  for (let i = 0; i < 50; i++) {
    positions.push(4, 1, 4);
    colors.push(0, 0, 255);
  }
  const { geometry, transform } = reconstructionGeometry({
    version: 1,
    kind: "sparse",
    positions,
    colors,
    cameras: [],
  });
  const points = geometry.getAttribute("position");
  const rgb = geometry.getAttribute("color");
  expect(points.count).toBe(100);
  expect(rgb.count).toBe(100);
  expect(points.getX(49)).toBe(-5);
  expect(points.getX(50)).toBe(5);
  expect(rgb.getX(49)).toBe(1);
  expect(rgb.getZ(50)).toBe(1);
  expect(transform(new Vector3(3, 1, 4)).toArray()).toEqual([0, 0, 0]);
});

it("centres an unsorted scan on its percentile limits and preserves mid-tone sRGB", () => {
  // The x coordinates visit 0 through 99 once each, with bounds 2 and 98
  // after excluding the tails. Their midpoint is 50 and their span is 10 scene units.
  const x = Array.from({ length: 100 }, (_, i) => (i * 37) % 100);
  const { geometry, transform } = reconstructionGeometry({
    kind: "dense",
    version: 1,
    positions: x.flatMap((v) => [v, 0, 1]),
    colors: x.flatMap(() => [128, 0, 255]),
    cameras: [],
  });
  expect(transform(new Vector3(50, 0, 1)).toArray()).toEqual([0, 0, 0]);
  expect(transform(new Vector3(2, 0, 1)).x).toBeCloseTo(-5);
  expect(transform(new Vector3(98, 0, 1)).x).toBeCloseTo(5);
  expect(geometry.getAttribute("color").getX(0)).toBeCloseTo(0.21586, 5);
});
