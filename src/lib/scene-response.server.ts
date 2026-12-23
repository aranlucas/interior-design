import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { packedSuffix, pointContentType, pointFormat, unpackPoints } from "./dense-preview";
import { acceptsGzip, storedResponse } from "./http.server";
import { load } from "./storage.server";
import type { ReconstructionResult } from "./types";

const decompress = promisify(gunzip);

// The caller has already checked that the current user owns this room and
// that this is still its saved result. PLY is always the original export.
export async function sceneResponse(
  request: Request,
  result: ReconstructionResult,
  format: string | null,
) {
  const download = format === "ply";
  if (download && result.kind !== "dense")
    throw new Response("Point cloud not found", { status: 404 });
  const stored = await load(result.key + (download ? ".ply" : ""));
  if (!stored) throw new Response("Reconstruction not found", { status: 404 });
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  const respond = (bytes: Uint8Array, type: string) => {
    headers.set("Content-Type", type);
    return storedResponse(bytes, headers);
  };
  if (download) {
    headers.set("Content-Disposition", 'attachment; filename="room.ply"');
    return respond(stored, "application/octet-stream");
  }
  // Pass existing JSON through unchanged. Parsing a full point cloud during
  // the request stalls unrelated work on the server's event loop.
  if (!result.key.endsWith(packedSuffix)) return respond(stored, "application/json");
  if (format !== pointFormat)
    return Response.json(unpackPoints(await decompress(stored)), { headers });
  headers.set("Vary", "Accept-Encoding");
  if (!acceptsGzip(request)) return respond(await decompress(stored), pointContentType);
  headers.set("Content-Encoding", "gzip");
  return respond(stored, pointContentType);
}
