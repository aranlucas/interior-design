import { createFileRoute } from "@tanstack/react-router";
import { login, callback, logout } from "../../../lib/auth.server";
import { handle } from "../../../lib/http.server";
export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) =>
        handle(async () => {
          const path = new URL(request.url).pathname;
          if (path === "/api/auth/login") return login(request);
          if (path === "/api/auth/callback/sidequest") return callback(request);
          return new Response("Not found", { status: 404 });
        }),
      POST: ({ request }) =>
        handle(async () => {
          if (new URL(request.url).pathname !== "/api/auth/logout")
            return new Response("Not found", { status: 404 });
          return logout(request);
        }),
    },
  },
});
