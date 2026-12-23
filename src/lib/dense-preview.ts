import type { ReconstructedScene } from "./reconstruction";

export const pointFormat = "points-v1";
export const pointContentType = "application/vnd.roomform.points-v1";

// The dense exporter already rounds positions to five places. Store those
// integers losslessly in four byte planes, low byte first, then interleaved
// RGB. Keeping the similar high bytes together helps gzip. One UTF-8 JSON
// line carries the count and the remaining scene fields (including cameras).
const scale = 100_000;
const limit = 200_000;

export function unpackPoints(data: Uint8Array): ReconstructedScene {
  const end = data.indexOf(10);
  if (end < 0) throw new Error("Missing point cloud header.");
  const { count, metadata } = JSON.parse(new TextDecoder().decode(data.subarray(0, end)));
  const bytes = data.subarray(end + 1);
  const n = count * 3;
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > limit ||
    bytes.length !== n * 5 ||
    metadata?.version !== 1 ||
    metadata?.kind !== "dense" ||
    !Array.isArray(metadata.cameras)
  ) {
    throw new Error("Invalid point cloud data.");
  }
  const positions = Array<number>(n),
    colors = Array<number>(n);
  for (let i = 0; i < n; i++) {
    const x = bytes[i] | (bytes[i + n] << 8) | (bytes[i + 2 * n] << 16) | (bytes[i + 3 * n] << 24);
    positions[i] = x / scale;
    colors[i] = bytes[i + 4 * n];
  }
  return { ...metadata, positions, colors };
}
