import { createFileRoute } from "@tanstack/react-router";
import { requireUser, sameOrigin } from "../../lib/auth.server";
import { previewBytes, saveDesignPreview } from "../../lib/room-actions.server";
import { uuid } from "../../lib/validation";
import { handle } from "../../lib/http.server";
export const Route = createFileRoute("/api/designs/preview")({
  server: {
    handlers: {
      POST: ({ request }) =>
        handle(async () => {
          sameOrigin(request);
          const user = await requireUser(request);
          const form = await request.formData();
          const result = await saveDesignPreview(
            user.sub,
            uuid.parse(form.get("roomId")),
            uuid.parse(form.get("designId")),
            await previewBytes(form.get("preview")),
            form.get("previewOnly") === "1",
          );
          return Response.json(result);
        }),
    },
  },
});
