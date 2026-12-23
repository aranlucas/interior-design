import * as THREE from "three";
import type { RecoveredCamera } from "./reconstruction";

// Propagate the local median into holes, one ring at a time. A bounded radius
// leaves large unseen regions empty, and the median avoids averaging across edges.
export function completeDepth(samples: Float32Array, width: number, passes: number) {
  let depth = samples;
  const neighbors: number[] = [];
  for (let pass = 0; pass < passes; pass++) {
    const next = depth.slice();
    let changed = false;
    for (let i = 0; i < depth.length; i++) {
      if (depth[i]) continue;
      neighbors.length = 0;
      const x = i % width;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width) continue;
          const z = depth[i + dy * width + dx];
          if (z > 0) neighbors.push(z);
        }
      if (neighbors.length < 3) continue;
      neighbors.sort((a, b) => a - b);
      next[i] = neighbors[Math.floor(neighbors.length / 2)];
      changed = true;
    }
    if (!changed) break;
    depth = next;
  }
  return depth;
}

// Reproject the multi-view cloud into a recovered camera, keeping the nearest
// depth in each cell. The mesh remains in world space when the user orbits.
export function roomSurface(
  points: THREE.BufferAttribute,
  position: THREE.Vector3,
  rotation: THREE.Quaternion,
  pose: RecoveredCamera,
  radius: number,
) {
  const scale = 224 / Math.max(pose.width, pose.height);
  const width = Math.max(2, Math.round(pose.width * scale)),
    height = Math.max(2, Math.round(pose.height * scale));
  const samples = new Float32Array(width * height);
  const inverse = rotation.clone().invert(),
    p = new THREE.Vector3();
  for (let i = 0; i < points.count; i++) {
    p.fromBufferAttribute(points, i).sub(position).applyQuaternion(inverse);
    if (p.z <= 0) continue;
    const x = Math.round(((pose.cx + (pose.fx * p.x) / p.z) * (width - 1)) / pose.width);
    const y = Math.round(((pose.cy + (pose.fy * p.y) / p.z) * (height - 1)) / pose.height);
    if (x < 0 || x >= width || y < 0 || y >= height) continue;
    const k = y * width + x;
    if (!samples[k] || samples[k] > p.z) samples[k] = p.z;
  }
  const depth = completeDepth(samples, width, radius);
  const vertices = new Float32Array(depth.length * 3),
    uv = new Float32Array(depth.length * 2);
  const indices: number[] = [];
  function face(a: number, b: number, c: number) {
    const near = Math.min(depth[a], depth[b], depth[c]);
    // Do not stretch a surface from the edge of a chair to the wall behind it.
    if (near && Math.max(depth[a], depth[b], depth[c]) < near * 1.1) indices.push(a, b, c);
  }
  for (let i = 0; i < depth.length; i++) {
    const x = i % width,
      y = Math.floor(i / width),
      z = depth[i];
    const u = x / (width - 1),
      v = y / (height - 1);
    p.set(
      ((u * pose.width - pose.cx) * z) / pose.fx,
      ((v * pose.height - pose.cy) * z) / pose.fy,
      z,
    )
      .applyQuaternion(rotation)
      .add(position)
      .toArray(vertices, i * 3);
    uv[2 * i] = u;
    uv[2 * i + 1] = 1 - v;
    if (x && y) {
      face(i - width - 1, i - 1, i - width);
      face(i - width, i - 1, i);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  return geometry;
}
