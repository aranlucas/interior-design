import { parseProductPage, type ProductPage } from "./product-page";
import { z } from "zod";
import { extractProductDimensions, shopifySize } from "./product-dimensions";
import { fetchPublic, publicUrl } from "./public-fetch.server";
export function extractPageReference(html: string, pageUrl: URL) {
  return pageReference(parseProductPage(html), pageUrl);
}
function pageReference(page: ProductPage, pageUrl: URL) {
  const { meta, primary } = page;
  const amazon =
    /(^|\.)amazon\.(com|ca|co\.uk|de|fr|it|es|co\.jp|com\.au|in|com\.br|com\.mx|nl|se|pl|ie|com\.be|eg|sg|sa|com\.tr|ae|cn)$/.test(
      pageUrl.hostname,
    );
  if (amazon && (page.challenge || /robot check|amazon captcha/i.test(page.title)))
    throw new Error("Amazon blocked this product request. Upload the product photo instead.");
  const title = (
    (amazon && page.amazonTitle) ||
    meta.get("og:title") ||
    meta.get("twitter:title") ||
    page.heading ||
    page.title
  )
    .trim()
    .slice(0, 120);
  let image: string | undefined;
  if (amazon && primary) {
    image = primary.hires?.trim();
    if (!image) {
      try {
        const dynamic: unknown = JSON.parse(primary.dynamic || "{}");
        if (dynamic && typeof dynamic === "object" && !Array.isArray(dynamic)) {
          let largest = 0;
          for (const [url, size] of Object.entries(dynamic)) {
            if (
              Array.isArray(size) &&
              size.length === 2 &&
              size.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0) &&
              size[0] * size[1] > largest
            ) {
              largest = size[0] * size[1];
              image = url;
            }
          }
        }
      } catch {
        /* The displayed image still works when the resolution map is malformed. */
      }
    }
    image ||= primary.src;
    if (image && !/^https?:|^\/\//i.test(image)) image = undefined;
  }
  image ||=
    meta.get("og:image:secure_url") ||
    meta.get("og:image") ||
    meta.get("twitter:image") ||
    meta.get("twitter:image:src") ||
    productImage(page.products) ||
    page.fallback;
  if (!image)
    throw new Error("This page does not share a product image. Upload a reference photo instead.");
  const url = new URL(image, pageUrl);
  if (url.protocol === "http:") url.protocol = "https:";
  return { title, imageUrl: publicUrl(url) };
}
function productImage(products: ProductPage["products"]) {
  for (const obj of products) {
    const image = Array.isArray(obj.image) ? obj.image[0] : obj.image;
    if (typeof image === "string" && image) return image;
    if (image && typeof image === "object") {
      const data = image as Record<string, unknown>;
      const url = data.url || data.contentUrl;
      if (typeof url === "string" && url) return url;
    }
  }
}
const shopifyProduct = z.object({
  title: z.string(),
  options: z
    .array(
      z.object({ name: z.string(), position: z.number().optional(), values: z.array(z.string()) }),
    )
    .optional(),
  variants: z.array(
    z.object({
      id: z.union([z.string(), z.number()]),
      title: z.string().optional(),
      options: z.array(z.string()).optional(),
      featured_image: z.object({ src: z.string() }).nullable().optional(),
    }),
  ),
});
export async function importProduct(source: string) {
  const url = publicUrl(source);
  const page = await fetchPublic(url, 5_000_000);
  if (["image/jpeg", "image/png", "image/webp"].includes(page.type)) {
    if (page.bytes.length > 2_500_000) throw new Error("Use an image smaller than 2.5 MB.");
    return {
      bytes: page.bytes,
      type: page.type,
      title: "Image reference",
      notes: "",
      dimensions: undefined,
      availableSizes: [] as string[],
    };
  }
  if (!["text/html", "application/xhtml+xml"].includes(page.type))
    throw new Error("Use a product page or a JPG, PNG or WebP image link.");
  const html = page.bytes.toString();
  const productPage = parseProductPage(html);
  let reference = pageReference(productPage, page.url);
  let notes = "";
  let dimensions = extractProductDimensions(productPage);
  let availableSizes: string[] = [];
  const variantId = url.searchParams.get("variant");
  if (
    /\/products\/[^/]+\/?$/.test(page.url.pathname) &&
    /cdn\.shopify\.com|Shopify\.shop/.test(html)
  ) {
    const productUrl = new URL(page.url);
    productUrl.pathname = productUrl.pathname.replace(/\/$/, "") + ".js";
    productUrl.search = "";
    try {
      const result = await fetchPublic(productUrl, 3_000_000);
      const product = shopifyProduct.safeParse(JSON.parse(result.bytes.toString()));
      if (!product.success) throw new Error("Product details unavailable");
      const sizes = shopifySize(product.data, variantId || undefined);
      dimensions = sizes.dimensions || dimensions;
      availableSizes = sizes.availableSizes;
      if (variantId) {
        const variant = product.data.variants.find((v) => String(v.id) === variantId);
        if (!variant) throw new Error("Selected variant unavailable");
        if (variant.featured_image?.src)
          reference = {
            title: `${product.data.title}${variant.title ? ` — ${variant.title}` : ""}`.slice(
              0,
              120,
            ),
            imageUrl: publicUrl(new URL(variant.featured_image.src, page.url)),
          };
        notes = variant.title ? `Selected product variant: ${variant.title}` : "";
      }
    } catch (error) {
      if (variantId)
        throw new Error(
          "Could not verify the selected product variant. Upload its photo instead.",
          { cause: error },
        );
    }
  }
  const image = await fetchPublic(reference.imageUrl, 2_500_000);
  if (!["image/jpeg", "image/png", "image/webp"].includes(image.type))
    throw new Error(
      "This page uses an unsupported image format. Upload a JPG, PNG or WebP instead.",
    );
  return {
    bytes: image.bytes,
    type: image.type,
    title: reference.title || "Product reference",
    notes,
    dimensions,
    availableSizes,
  };
}
