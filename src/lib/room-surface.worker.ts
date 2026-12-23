import { roomSurface } from "./room-surface";
import type { RecoveredCamera } from "./reconstruction";

let points: Float32Array;
self.onmessage = ({ data }: MessageEvent<Float32Array | RecoveredCamera[]>) => {
  if (data instanceof Float32Array) {
    points = data;
    return;
  }
  const surfaces = data.map((pose) => roomSurface(points, pose));
  self.postMessage(surfaces, {
    transfer: surfaces.flatMap(({ vertices, uv, indices }) => [
      vertices.buffer,
      uv.buffer,
      indices.buffer,
    ]),
  });
};
