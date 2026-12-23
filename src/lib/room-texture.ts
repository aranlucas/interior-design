import { SRGBColorSpace, Texture } from "three";
import { assetUrl } from "./types";

// Room photos are same-origin. Match the stage <img> request so the browser
// can reuse the photo instead of fetching it again in TextureLoader's CORS mode.
export function roomTexture(
  key: string,
  ready: (texture: Texture) => void,
  failed: () => void,
  priority: HTMLImageElement["fetchPriority"] = "auto",
) {
  const texture = new Texture<HTMLImageElement>();
  texture.colorSpace = SRGBColorSpace;
  const image = new Image();
  image.fetchPriority = priority;
  let disposed = false;
  texture.addEventListener("dispose", () => {
    disposed = true;
    image.onload = image.onerror = null;
    if (!image.complete) image.removeAttribute("src");
  });
  image.onload = async () => {
    // Decode outside the draw. Some browsers can upload an image that loads
    // successfully even when explicit decode() rejects.
    await image.decode().catch(() => undefined);
    if (disposed) return;
    texture.image = image;
    texture.needsUpdate = true;
    ready(texture);
  };
  image.onerror = failed;
  image.src = assetUrl(key);
  return texture;
}
