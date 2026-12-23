import { setImmediate as yieldToIO } from "node:timers/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { pointContentType, pointFormat, unpackPoints } from "./dense-preview";
import { acceptsGzip } from "./http.server";
import { load } from "./storage.server";
import type { ReconstructionResult } from "./types";

const decompress = promisify(gunzip);
export const packedSuffix = "." + pointFormat + ".gz";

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
    headers.set("Content-Length", String(bytes.byteLength));
    return new Response(streamBytes(bytes), { headers });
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

// Yield slices under backpressure, without copying a whole cloud into a
// second buffer or making the HTTP server flush a multi-MB body at once.
function streamBytes(bytes: Uint8Array) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const end = Math.min(bytes.length, offset + 64 * 1024);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
      if (offset === bytes.length) return controller.close();
      // Response middleware scans each chunk synchronously. Allow other
      // requests to run even when a fast socket never applies backpressure.
      await yieldToIO();
    },
  });
}
