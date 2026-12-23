import type { ReconstructedScene } from "./reconstruction";

export const pointFormat = "points-v1";
export const packedSuffix = "." + pointFormat + ".gz";
export const pointContentType = "application/vnd.roomform.points-v1";

// The dense exporter already rounds positions to five places. Store those
// integers losslessly in four byte planes, low byte first, then interleaved
// RGB. Keeping the similar high bytes together helps gzip. One UTF-8 JSON
// line carries the count and the remaining scene fields (including cameras).
export const pointScale = 100_000;
export const pointLimit = 200_000;
export const minPackedPoints = 1024;

export type SceneMetadata = Omit<ReconstructedScene, "positions" | "colors">;
export type WriteCoordinate = (index: number, scaled: number, color: number) => boolean;
// An absent field allows packing a materialized scene. Null marks a deliberate
// JSON fallback so a late overflow never triggers a second packing attempt.
export type ScenePreview =
  | { scene: ReconstructedScene; packed?: null; pointCount?: number }
  | { scene: SceneMetadata; packed: Uint8Array; pointCount: number };

// Both existing scenes and the binary PLY reader can write straight into the
// byte planes. A rejected sample discards the whole buffer in favour of JSON.
export function packCoordinates(
  metadata: SceneMetadata,
  count: number,
  read: (write: WriteCoordinate) => boolean,
) {
  if (metadata.kind !== "dense" || !Number.isInteger(count) || count < 1 || count > pointLimit)
    return;
  const n = count * 3;
  const header = new TextEncoder().encode(JSON.stringify({ count, metadata }) + "\n");
  const data = new Uint8Array(header.length + n * 5);
  data.set(header);
  const bytes = data.subarray(header.length);
  const ok = read((i, x, c) => {
    if ((x | 0) !== x || (c & 255) !== c) return false;
    bytes[i] = x;
    bytes[i + n] = x >>> 8;
    bytes[i + 2 * n] = x >>> 16;
    bytes[i + 3 * n] = x >>> 24;
    bytes[i + 4 * n] = c;
    return true;
  });
  return ok ? data : undefined;
}

export function packPoints(scene: ReconstructedScene) {
  const { positions, colors, ...metadata } = scene;
  if (positions.length !== colors.length) return;
  return packCoordinates(metadata, positions.length / 3, (write) => {
    for (let i = 0; i < positions.length; i++) {
      const x = Math.round(positions[i] * pointScale);
      if (x / pointScale !== positions[i] || !write(i, x, colors[i])) return false;
    }
    return true;
  });
}

type PackedScene = SceneMetadata & { scaledPositions: Int32Array; colors: Uint8Array };
export type ViewerScene = ReconstructedScene | PackedScene;

function readPlanes(data: Uint8Array) {
  const end = data.indexOf(10);
  if (end < 0) throw new Error("Missing point cloud header.");
  const { count, metadata } = JSON.parse(new TextDecoder().decode(data.subarray(0, end)));
  const bytes = data.subarray(end + 1);
  const n = count * 3;
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > pointLimit ||
    bytes.length !== n * 5 ||
    metadata?.version !== 1 ||
    metadata?.kind !== "dense" ||
    !Array.isArray(metadata.cameras)
  ) {
    throw new Error("Invalid point cloud data.");
  }
  return { metadata, bytes, n };
}

function packedCoordinate(bytes: Uint8Array, n: number, i: number) {
  return bytes[i] | (bytes[i + n] << 8) | (bytes[i + 2 * n] << 16) | (bytes[i + 3 * n] << 24);
}

// Keep the packed precision in the query cache. Copy only the final RGB bytes
// so they don't keep the four coordinate planes alive after decoding.
export function decodeViewerPoints(data: Uint8Array): PackedScene {
  const { metadata, bytes, n } = readPlanes(data);
  const scaledPositions = new Int32Array(n);
  for (let i = 0; i < n; i++) scaledPositions[i] = packedCoordinate(bytes, n, i);
  return { ...metadata, scaledPositions, colors: Uint8Array.from(bytes.subarray(4 * n)) };
}

// The JSON API still needs normal arrays.
export function unpackPoints(data: Uint8Array): ReconstructedScene {
  const { metadata, bytes, n } = readPlanes(data);
  const positions = Array<number>(n),
    colors = Array<number>(n);
  for (let i = 0; i < n; i++) {
    positions[i] = packedCoordinate(bytes, n, i) / pointScale;
    colors[i] = bytes[i + 4 * n];
  }
  return { ...metadata, positions, colors };
}
