import { Duplex } from "node:stream";
import { createGzip } from "node:zlib";

export function acceptsGzip(request: Request) {
  return request.headers
    .get("Accept-Encoding")
    ?.split(",")
    .some((token) => token.trim().toLowerCase() === "gzip");
}

export async function handle(work: () => Promise<Response>) {
  try {
    return await work();
  } catch (e) {
    if (e instanceof Response) return e;
    console.error("Studio request failed", e instanceof Error ? e.name : "UnknownError");
    return Response.json(
      {
        error:
          e instanceof Error && !("statusCode" in e)
            ? e.message
            : "The image service could not complete this request. Check your API key, quota, and model access, then try again.",
      },
      { status: 400 },
    );
  }
}

// Let an image finish in a short burst, but yield between chunks for
// autosaves. Only streams asking for data have a turn, so a stalled client
// cannot hold up the queue. Rotate after 2 MiB for large files.
const chunkSize = 64 * 1024;
const waiting = new Map<symbol, () => void>();
let preferred: symbol | undefined;
let remaining = 0;

function nextChunk() {
  if (!preferred || !remaining || !waiting.has(preferred)) {
    preferred = waiting.keys().next().value;
    remaining = 32;
  }
  if (!preferred) return;
  const ready = waiting.get(preferred)!;
  waiting.delete(preferred);
  remaining--;
  ready();
  setImmediate(nextChunk);
}

function waitForChunk(id: symbol) {
  return new Promise<void>((ready) => {
    if (!preferred && !waiting.size) setImmediate(nextChunk);
    waiting.set(id, ready);
  });
}

// Yield slices under backpressure, without copying a whole image or scene into a
// second buffer or making the HTTP server flush a multi-MB body at once.
export function storedResponse(bytes: Uint8Array, init: HeadersInit) {
  const headers = new Headers(init);
  headers.set("Content-Length", String(bytes.byteLength));
  if (bytes.byteLength <= chunkSize)
    return new Response(bytes as Uint8Array<ArrayBuffer>, { headers });
  const id = Symbol();
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const end = Math.min(bytes.length, offset + chunkSize);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
      if (offset === bytes.length) return controller.close();
      // Response middleware scans each chunk synchronously. Allow other
      // requests to run even when a fast socket never applies backpressure.
      return waitForChunk(id);
    },
  });
  return new Response(stream, { headers });
}

// New studio clients merge changed fields into the active room. Older clients
// still expect the complete design history on every successful mutation.
export function changeOnly(request: Request) {
  return new URL(request.url).searchParams.get("changeOnly") === "1";
}

// Stream the rendered room, room data and saved scenes without buffering them.
// Keep authentication, media, errors, and small status responses on their original path.
export function compressStudioResponse(request: Request, response: Response) {
  if (
    request.method !== "GET" ||
    response.status !== 200 ||
    !response.body ||
    response.headers.has("Content-Encoding")
  )
    return response;
  const url = new URL(request.url);
  const type = response.headers.get("Content-Type") ?? "";
  const room = url.pathname.startsWith("/rooms/") && type.startsWith("text/html");
  // Client-side navigation reads a private server function, skipping the HTML.
  const roomData =
    url.pathname === "/api/rooms" ||
    ((url.pathname.startsWith("/_serverFn/") || url.pathname === "/api/generate") &&
      response.headers.get("Cache-Control") === "private, no-store");
  const scene = url.pathname === "/api/reconstruct" && url.searchParams.has("resultId");
  if (!room && !((roomData || scene) && type.startsWith("application/json"))) return response;

  const headers = new Headers(response.headers);
  headers.append("Vary", "Accept-Encoding");
  if (!acceptsGzip(request)) return new Response(response.body, { headers });
  headers.delete("Content-Length");
  headers.set("Content-Encoding", "gzip");
  // Numeric point clouds are large. Level 2 spends less CPU for nearly the same transfer size.
  const compression = Duplex.toWeb(createGzip({ level: 2 })) as ReadableWritablePair<
    Uint8Array<ArrayBuffer>,
    Uint8Array<ArrayBuffer>
  >;
  return new Response(response.body.pipeThrough(compression), { headers });
}
