import { parse, type DefaultTreeAdapterTypes as HTML } from "parse5";

type Product = Record<string, unknown>;

function collectProducts(value: unknown, products: Product[], depth = 0) {
  if (!value || typeof value !== "object" || depth > 6) return;
  const item = value as Product;
  const type = item["@type"];
  if (type === "Product" || (Array.isArray(type) && type.includes("Product"))) products.push(item);
  for (const child of Object.values(item)) collectProducts(child, products, depth + 1);
}

// Visit descendants in document order without recursing through untrusted HTML.
function* descendants(root: HTML.ParentNode) {
  const stack = [{ children: root.childNodes, index: 0, main: false }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const node = frame.children[frame.index++];
    if (!node) {
      stack.pop();
      continue;
    }
    yield { node, inMain: frame.main };
    if (!("tagName" in node)) continue;
    // Template content is a separate fragment. Only a main inside it scopes its images.
    const template = "content" in node;
    const children = template ? node.content.childNodes : node.childNodes;
    if (children.length)
      stack.push({
        children,
        index: 0,
        main: !template && (frame.main || node.tagName === "main" || attr(node, "role") === "main"),
      });
  }
}

function attr(el: HTML.Element, name: string) {
  return el.attrs.find((a) => a.name === name)?.value;
}

function text(el: HTML.Element) {
  let result = "";
  for (const { node } of descendants(el)) if ("value" in node) result += node.value;
  return result;
}

export function parseProductPage(html: string) {
  const meta = new Map<string, string | undefined>();
  const products: Product[] = [];
  let title = "";
  let heading: string | undefined;
  let amazonTitle: string | undefined;
  let primary: HTML.Element | undefined;
  let challenge = false;
  let fallback: HTML.Element | undefined;

  for (const { node, inMain } of descendants(parse(html))) {
    if (!("tagName" in node)) continue;
    const tag = node.tagName;
    const id = attr(node, "id");
    if (tag === "title") title += text(node);
    if (tag === "h1") heading ??= text(node);
    if (id === "productTitle") amazonTitle ??= text(node).trim();
    if (id === "landingImage" || id === "imgBlkFront" || id === "ebooksImgBlkFront")
      primary ??= node;
    if (
      id === "captchacharacters" ||
      (tag === "form" && attr(node, "action")?.includes("validateCaptcha"))
    )
      challenge = true;
    if (tag === "meta") {
      for (const [key, prefix] of [
        ["property", "og:"],
        ["name", "twitter:"],
      ]) {
        const field = attr(node, key);
        if (field?.startsWith(prefix) && !meta.has(field)) meta.set(field, attr(node, "content"));
      }
    }
    if (tag === "script" && attr(node, "type")?.toLowerCase() === "application/ld+json") {
      try {
        collectProducts(JSON.parse(text(node)), products);
      } catch {
        // Ignore malformed blocks and keep looking for other products.
      }
    }
    if (
      !fallback &&
      (attr(node, "itemprop") === "image" || (inMain && tag === "img")) &&
      !/logo|icon|badge|avatar|sprite/i.test(
        (attr(node, "alt") || "") + " " + (attr(node, "src") || ""),
      )
    )
      fallback = node;
  }
  return {
    title,
    heading,
    amazonTitle,
    challenge,
    meta,
    products,
    primary: primary && {
      hires: attr(primary, "data-old-hires"),
      dynamic: attr(primary, "data-a-dynamic-image"),
      src: attr(primary, "data-src") || attr(primary, "src"),
    },
    fallback:
      fallback &&
      (attr(fallback, "content") || attr(fallback, "data-src") || attr(fallback, "src")),
  };
}
export type ProductPage = ReturnType<typeof parseProductPage>;
