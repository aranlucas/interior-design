import type { User } from "./types";
import { designModes, peopleOptions, lightingOptions, orientations } from "./design-options";
export type Session = {
  user: Pick<User, "name"> | null;
  local: boolean;
  authConfigured: boolean;
  generationConfigured: boolean;
  viaZeroRouter?: boolean;
  imageModel: string;
};
export const studioUrls = {
  session: "/api/session",
  rooms: "/api/rooms",
  roomChanges: "/api/rooms?changeOnly=1",
  reconstructionChanges: "/api/reconstruct?changeOnly=1",
  generation: "/api/generate",
  editDesign: "/api/designs/edit",
  media: "/api/media",
  designPreview: "/api/designs/preview",
  importReference: "/api/import?changeOnly=1",
} as const;
export type View = "photo" | "room" | "design" | "compare";
export async function request(path: string, init?: RequestInit) {
  const r = await fetch(path, init);
  if (!r.ok) {
    const text = await r.text();
    try {
      throw new Error(JSON.parse(text).error || text);
    } catch (e) {
      if (e instanceof SyntaxError) throw new Error(text);
      throw e;
    }
  }
  return r;
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json();
}
export const json = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
export const styleGroups = [
  {
    group: "Popular",
    items: [
      "Warm minimalism",
      "Scandinavian",
      "Japandi",
      "Mid-century modern",
      "Organic modern",
      "Minimalist",
      "Modern",
    ],
  },
  {
    group: "Classic",
    items: [
      "French country",
      "Parisian",
      "Traditional",
      "Rustic",
      "Farmhouse",
      "Mediterranean",
      "Art Deco",
      "Industrial",
      "Vintage",
      "Coastal",
    ],
  },
  {
    group: "Bold",
    items: ["Bohemian", "Maximalist", "Eclectic", "Retro", "Luxury", "Futuristic", "Cyberpunk"],
  },
  { group: "Nature", items: ["Zen", "Tropical", "Biophilic", "Bali"] },
] as const;
export const styles = styleGroups.flatMap((g) => g.items);
export const roomTypes = [
  "Living room",
  "Bedroom",
  "Dining room",
  "Kitchen",
  "Home office",
  "Bathroom",
  "Kids room",
  "Hallway",
  "Laundry room",
  "Closet",
  "Gym",
  "Attic",
  "Garden",
  "Patio",
  "House exterior",
  "Balcony",
  "Other",
];
export type Mode = (typeof designModes)[number];
export type People = (typeof peopleOptions)[number];
export type Lighting = (typeof lightingOptions)[number];
export type Orientation = (typeof orientations)[number];
export const modes: { id: Mode; label: string; hint: string }[] = [
  {
    id: "redesign",
    label: "Redesign",
    hint: "Keep the room's architecture; restyle and refurnish it.",
  },
  { id: "stage", label: "Stage", hint: "Fill an empty or bare room using your references." },
  {
    id: "paint",
    label: "Paint",
    hint: "Keep furniture and layout; change colors, finishes, and surfaces only.",
  },
  { id: "empty", label: "Empty", hint: "Remove all furniture and decor, keep the architecture." },
  {
    id: "sketch",
    label: "Sketch",
    hint: "Render a sketch or 3D screenshot into a photorealistic room.",
  },
  {
    id: "freestyle",
    label: "Freestyle",
    hint: "Compose a room from the type, style, and brief alone — no photo needed.",
  },
];
const capitalize = (value: string) => value[0].toUpperCase() + value.slice(1);
export const peopleChoices = peopleOptions.map((id) => ({ id, label: capitalize(id) }));
export const lightingChoices = lightingOptions.map((id) => ({ id, label: capitalize(id) }));
export const orientationChoices: { id: Orientation; label: string }[] = [
  { id: "landscape", label: "Landscape" },
  { id: "portrait", label: "Portrait" },
  { id: "square", label: "Square" },
];
export const accept = "image/jpeg,image/png,image/webp";

function downscale(image: ImageBitmap | HTMLCanvasElement | HTMLImageElement, edge: number) {
  const width = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
  const height = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
  const scale = Math.min(1, edge / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function jpeg(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => {
        // Release the temporary canvas backing store before decoding the next file.
        canvas.width = 0;
        if (blob) resolve(blob);
        else reject(new Error("Could not prepare photo."));
      },
      "image/jpeg",
      quality,
    ),
  );
}

export const assetPreviewEdge = 256;

export async function compress(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
    throw new Error("Choose a JPG, PNG or WebP image.");
  if (file.size > 25_000_000) throw new Error("Choose a photo smaller than 25 MB.");
  const image = await createImageBitmap(file);
  let canvas;
  try {
    canvas = downscale(image, 1600);
  } finally {
    image.close();
  }
  // Reuse the decoded pixels. A small original can serve as its own thumbnail.
  const [blob, preview] = await Promise.all([
    jpeg(canvas, 0.88),
    Math.max(canvas.width, canvas.height) > assetPreviewEdge
      ? makePreview(canvas, assetPreviewEdge).catch(() => undefined)
      : undefined,
  ]);
  return {
    file: new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpeg", { type: "image/jpeg" }),
    preview,
  };
}

export async function makePreview(source: HTMLCanvasElement | HTMLImageElement, edge: number) {
  return jpeg(downscale(source, edge), 0.82);
}
