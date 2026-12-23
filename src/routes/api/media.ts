import { createFileRoute } from "@tanstack/react-router";
import { requireUser, sameOrigin } from "../../lib/auth.server";
import { load, ownerPrefix } from "../../lib/storage.server";
import { handle } from "../../lib/http.server";
import { saveAssetPreview, previewBytes } from "../../lib/room-actions.server";
import { uuid } from "../../lib/validation";
export const Route = createFileRoute("/api/media")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handle(async () => {
          sameOrigin(request);
          const user = await requireUser(request);
          const form = await request.formData();
          const previewKey = await saveAssetPreview(
            user.sub,
            uuid.parse(form.get("roomId")),
            uuid.parse(form.get("assetId")),
            await previewBytes(form.get("preview")),
          );
          return Response.json({ previewKey });
        }),
      GET: ({ request }) =>
        handle(async () => {
          const u = await requireUser(request);
          const key = new URL(request.url).searchParams.get("key") || "";
          if (
            !key.startsWith(ownerPrefix(u.sub)) ||
            key.includes("..") ||
            !/(\.(png|jpeg|webp)|-layout\.json|-prompt\.txt)$/.test(key)
          )
            return new Response("Not found", { status: 404 });
          const bytes = await load(key);
          if (!bytes) return new Response("Not found", { status: 404 });
          return new Response(bytes as Uint8Array<ArrayBuffer>, {
            headers: {
              "Content-Type": key.endsWith("-layout.json")
                ? "application/json"
                : key.endsWith("-prompt.txt")
                  ? "text/plain; charset=utf-8"
                  : `image/${key.split(".").pop()}`,
              "Cache-Control": "private, max-age=31536000, immutable",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }),
    },
  },
});
