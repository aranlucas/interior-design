import * as THREE from "three";
import type { ReconstructedScene } from "./reconstruction";

/** Normalize the central 96% of each axis, using the same transform for points and cameras. */
export function reconstructionGeometry(data: ReconstructedScene) {
  const values = new Float64Array(data.positions.length / 3);
  const center = new THREE.Vector3();
  let extent = 0.01;
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < values.length; i++) values[i] = data.positions[3 * i + axis];
    values.sort();
    const low = values[Math.floor(values.length * 0.02)] ?? 0;
    const high = values[Math.floor(values.length * 0.98)] ?? 1;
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
  const positions = new Float32Array(data.positions.length);
  const colors = new Float32Array(data.positions.length);
  const point = new THREE.Vector3();
  const color = new THREE.Color();
  let offset = 0;
  for (let i = 0; i < data.positions.length; i += 3) {
    transform(point.fromArray(data.positions, i));
    if (point.lengthSq() > 60 * 60) continue;
    point.toArray(positions, offset);
    color
      .setRGB(
        data.colors[i] / 255,
        data.colors[i + 1] / 255,
        data.colors[i + 2] / 255,
        THREE.SRGBColorSpace,
      )
      .toArray(colors, offset);
    offset += 3;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions.subarray(0, offset), 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors.subarray(0, offset), 3));
  return { geometry, upright, transform };
}
