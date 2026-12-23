import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import { compressStudioResponse } from "./lib/http.server";

const handle = createStartHandler(defaultStreamHandler);

export default createServerEntry({
  async fetch(request, options) {
    return compressStudioResponse(request, await handle(request, options));
  },
});
