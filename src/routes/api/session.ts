import { createFileRoute } from "@tanstack/react-router";
import { handle } from "../../lib/http.server";
import { browserSession, readSession } from "../../lib/studio-bootstrap.server";

export const Route = createFileRoute("/api/session")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handle(async () =>
          Response.json(browserSession(await readSession(request)), {
            headers: { "Cache-Control": "no-store" },
          }),
        ),
    },
  },
});
