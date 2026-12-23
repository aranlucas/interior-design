import { useEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, assetPreviewEdge, makePreview, studioUrls } from "../lib/studio-client";
import { assetUrl, type Asset, type Design } from "../lib/types";

type ThumbnailProps = { roomId: string; item: Asset | Pick<Design, "id" | "key" | "previewKey"> };

export function Thumbnail({ roomId, item }: ThumbnailProps) {
  if (item.previewKey)
    return (
      <img
        src={assetUrl(item.previewKey)}
        alt=""
        loading="lazy"
        decoding="async"
        fetchPriority="low"
      />
    );
  return <OriginalThumbnail key={item.key} roomId={roomId} item={item} />;
}

// Older rooms, imported references and new designs can lack a thumbnail.
// Request originals near the strip and reuse the decoded pixels for a small JPEG.
function OriginalThumbnail({ roomId, item }: ThumbnailProps) {
  const ref = useRef<HTMLImageElement>(null);
  const client = useQueryClient();
  const asset = "kind" in item;
  const { mutate } = useMutation({
    scope: { id: "thumbnail" },
    gcTime: 30_000,
    mutationFn: async ({ preview, signal }: { preview: Blob; signal: AbortSignal }) => {
      signal.throwIfAborted();
      const data = new FormData();
      data.set("roomId", roomId);
      data.set(asset ? "assetId" : "designId", item.id);
      if (!asset) data.set("previewOnly", "1");
      data.set("preview", preview, "preview.jpeg");
      const { previewKey } = await api<{ previewKey: string }>(
        asset ? studioUrls.media : studioUrls.designPreview,
        { method: "POST", body: data, signal },
      );
      // Remounts can reuse this key without writing a stale room over pending edits.
      client.setQueryData(["preview", item.key], previewKey);
    },
  });
  useEffect(() => {
    const image = ref.current!;
    const cached = client.getQueryData<string>(["preview", item.key]);
    if (cached) {
      image.loading = "lazy";
      image.src = assetUrl(cached);
      return;
    }
    const controller = new AbortController();
    let localUrl: string | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (controller.signal.aborted || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        image.onload = async () => {
          image.onload = null;
          if (asset && Math.max(image.naturalWidth, image.naturalHeight) <= assetPreviewEdge)
            return;
          const preview = await makePreview(image, asset ? assetPreviewEdge : 640).catch(
            () => null,
          );
          if (!preview || controller.signal.aborted) return;
          // Let the browser release the full-size image even while earlier uploads are pending.
          localUrl = URL.createObjectURL(preview);
          image.src = localUrl;
          mutate({ preview, signal: controller.signal });
        };
        image.src = assetUrl(item.key);
      },
      { rootMargin: "160px" },
    );
    observer.observe(image);
    return () => {
      observer.disconnect();
      image.onload = null;
      controller.abort();
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [asset, client, item.key, mutate]);
  return <img ref={ref} alt="" decoding="async" fetchPriority="low" />;
}
