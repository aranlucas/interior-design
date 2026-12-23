import * as THREE from "three";
import quickselect from "quickselect";
import { pointScale, type ViewerScene } from "./dense-preview";

/** Normalize the central 96% of each axis, using the same transform for points and cameras. */
export function reconstructionGeometry(data: ViewerScene) {
  const packed = "scaledPositions" in data;
  const coordinates = packed ? data.scaledPositions : data.positions;
  const units = packed ? pointScale : 1;
  const length = coordinates.length;
  const values = Array<number>(length / 3);
  const lower = Math.floor(values.length * 0.02);
  const upper = Math.floor(values.length * 0.98);
  const center = new THREE.Vector3();
  let extent = 0.01;
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < values.length; i++) values[i] = coordinates[3 * i + axis];
    // Only the two percentiles matter. Select the upper one in the remaining partition.
    quickselect(values, lower);
    quickselect(values, upper, lower + 1);
    const low = (values[lower] ?? 0) / units;
    const high = (values[upper] ?? units) / units;
    center.setComponent(axis, (low + high) / 2);
    extent = Math.max(extent, high - low);
  }
  const scale = 10 / extent;
  const up = new THREE.Vector3();
  data.cameras.forEach((pose) =>
    up.add(new THREE.Vector3(0, -1, 0).applyQuaternion(new THREE.Quaternion(...pose.rotation))),
  );
  if (up.lengthSq() < 0.0001) up.set(0, 1, 0);
  const upright = new THREE.Quaternion().setFromUnitVectors(
    up.normalize(),
    new THREE.Vector3(0, 1, 0),
  );
  const transform = (point: THREE.Vector3) =>
    point.sub(center).applyQuaternion(upright).multiplyScalar(scale);

  // Compact directly into the GPU buffers. Discard outliers and their colors together.
  const positions = new Float32Array(length);
  const colors = new Float32Array(length);
  const point = new THREE.Vector3();
  // PLY and COLMAP use 8-bit sRGB. Convert each level once instead of doing
  // three gamma conversions per point. Preserve fractional legacy samples.
  const color = new THREE.Color();
  const channel = (v: number) => color.setScalar(v / 255).convertSRGBToLinear().r;
  const linear = Float32Array.from({ length: 256 }, (_, i) => channel(i));
  let offset = 0;
  for (let i = 0; i < length; i += 3) {
    transform(
      point.set(coordinates[i] / units, coordinates[i + 1] / units, coordinates[i + 2] / units),
    );
    if (point.lengthSq() > 60 * 60) continue;
    point.toArray(positions, offset);
    for (let j = 0; j < 3; j++) {
      const v = data.colors[i + j];
      colors[offset + j] = linear[v] ?? channel(v);
    }
    offset += 3;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions.subarray(0, offset), 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors.subarray(0, offset), 3));
  return { geometry, upright, transform };
}
