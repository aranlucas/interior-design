import * as THREE from "three";
import type { RecoveredCamera } from "./reconstruction";

// Propagate the local median into holes, one ring at a time. A bounded radius
// leaves large unseen regions empty, and the median avoids averaging across edges.
export function completeDepth(
  samples: Float32Array,
  width: number,
  passes: number,
  rings?: Uint8Array,
) {
  const depth = samples.slice();
  const counts = new Uint8Array(depth.length);
  const queue = new Uint32Array(depth.length);
  let head = 0,
    tail = 0;
  // A hole becomes eligible exactly once, when its third neighbour arrives.
  // Visit only the border of the last ring instead of scanning the entire grid.
  function spread(i: number) {
    const x = i % width;
    const left = x === 0 ? 0 : -1;
    const right = x === width - 1 ? 0 : 1;
    for (let center = i - width; center <= i + width; center += width) {
      if (center < 0 || center >= depth.length) continue;
      for (let j = center + left; j <= center + right; j++) {
        if (!depth[j] && ++counts[j] === 3) queue[tail++] = j;
      }
    }
  }
  for (let i = 0; i < depth.length; i++) if (depth[i] > 0) spread(i);
  const neighbors = new Float32Array(8);
  const medians = new Float32Array(depth.length);
  for (let pass = 0; pass < passes && head < tail; pass++) {
    const end = tail;
    // Read all medians before publishing the ring. A same-pass update would
    // propagate depths farther than the chosen radius.
    for (let k = head; k < end; k++) {
      const i = queue[k],
        x = i % width;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width) continue;
          const z = depth[i + dy * width + dx];
          if (z > 0) {
            let j = n++;
            while (j > 0 && neighbors[j - 1] > z) {
              neighbors[j] = neighbors[j - 1];
              j--;
            }
            neighbors[j] = z;
          }
        }
      medians[k] = neighbors[n >> 1];
    }
    for (; head < end; head++) {
      const i = queue[head];
      depth[i] = medians[head];
      if (rings) rings[i] = pass + 1;
      if (pass + 1 < passes) spread(i);
    }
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
  // Supporting views stop after three rings to avoid projecting across
  // occlusions. Further passes fill only holes, so both views share vertices.
  const rings = new Uint8Array(samples.length);
  const depth = completeDepth(samples, width, 16, rings);
  const vertices = new Float32Array(depth.length * 3),
    uv = new Float32Array(depth.length * 2);
  // The longest edge is 224 cells, so every index fits in 16 bits.
  const indices = new Uint16Array((width - 1) * (height - 1) * 6);
  // Pack shared faces from the front and primary-only faces from the back.
  // Switching cameras then requires changing only the draw range.
  let shared = 0;
  let extra = indices.length;
  function face(a: number, b: number, c: number) {
    const near = Math.min(depth[a], depth[b], depth[c]);
    // Do not stretch a surface from the edge of a chair to the wall behind it.
    if (near && Math.max(depth[a], depth[b], depth[c]) < near * 1.1) {
      let offset: number;
      if (Math.max(rings[a], rings[b], rings[c]) <= 3) {
        offset = shared;
        shared += 3;
      } else {
        extra -= 3;
        offset = extra;
      }
      indices[offset] = a;
      indices[offset + 1] = b;
      indices[offset + 2] = c;
    }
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
  indices.copyWithin(shared, extra);
  const used = shared + indices.length - extra;
  geometry.setIndex(new THREE.BufferAttribute(indices.subarray(0, used), 1));
  return { geometry, supportCount: shared };
}
