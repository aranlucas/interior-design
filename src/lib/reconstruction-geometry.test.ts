import { Vector3 } from "three";
import { expect, it } from "vitest";
import { decodeViewerPoints } from "./dense-preview";
import { reconstructionGeometry } from "./reconstruction-geometry";

it("keeps signed packed points aligned with colours and cameras on repeat opens", () => {
  // X is +0.65536 then -0.65536. Both y values are 0.00256 and z is 0.00001.
  const cached = decodeViewerPoints(
    Buffer.concat([
      Buffer.from('{"count":2,"metadata":{"version":1,"kind":"dense","cameras":[]}}\n'),
      Buffer.from([0, 0, 1, 0, 0, 1]),
      Buffer.from([0, 1, 0, 0, 1, 0]),
      Buffer.from([1, 0, 0, 255, 0, 0]),
      Buffer.from([0, 0, 0, 255, 0, 0]),
      Buffer.from([255, 0, 0, 0, 128, 255]),
    ]),
  );
  // Selecting percentiles in place on the cached positions could reorder a later view.
  for (let open = 0; open < 2; open++) {
    const { geometry, transform } = reconstructionGeometry(cached);
    expect(Array.from(geometry.getAttribute("position").array)).toEqual([5, 0, 0, -5, 0, 0]);
    expect(transform(new Vector3(0, 0.00256, 0.00001)).toArray()).toEqual([0, 0, 0]);
    const colors = geometry.getAttribute("color");
    expect(colors.getX(0)).toBe(1);
    expect(colors.getY(1)).toBeCloseTo(0.21586, 5);
    expect(colors.getZ(1)).toBe(1);
  }
});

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
