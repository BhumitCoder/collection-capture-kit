import { ChunkedZipWriter, type ChunkedZipPart } from "@/lib/chunked-zip";
import {
  buildAdLaunchPlaybook,
  buildGoogleAdsCsv,
  buildMetaAdsCsv,
  buildNegativeKeywordsText,
  buildProductAdKitRecord,
  buildViralSocialCsv,
  buildWhatsappConciergeScripts,
  detectJewelryAttributes,
  formatCreativeSubline,
  type ProductAdKitRecord,
} from "@/lib/ad-growth-kit";
import {
  injectCleanBrandOwnership,
  renderLuxuryAdCreative,
  sanitizeImageBytes,
  type CleanBrandOwnership,
  type ImageTransformOptions,
} from "@/lib/image-forensics";
import {
  buildGoogleMerchantFeedTsv,
  buildImageSitemapXml,
  buildIndexNowPayload,
  buildProductSeoRecord,
  buildSeoKitCsv,
  buildShopifyHeadSnippet,
  normalizeBrandDomain,
  normalizeBrandName,
  slugifySeo,
  stripSourceBrandText,
  type ProductSeoRecord,
} from "@/lib/seo-kit";
import {
  fileNameHasCode,
  productFileCodes,
  readArticleCode,
  readProductPageMedia,
  textHasCode,
  wordOverlap,
} from "@/lib/product-page-media";
import {
  extensionFor,
  fetchMediaBytes,
  getArchiveDownloadFilename,
  replacePathExtension,
  resolveFilenameMode,
  safeAssetName,
  sanitizeDownloadFolderName,
  withComputedProgress,
  type ArchiveCleanOptions,
  type ExportProgress,
  type ExportResult,
} from "@/lib/shopify-storefront";
import { stripVideoContainerMetadata } from "@/lib/video-forensics";

export const UNIVERSAL_PAGE_SIZE = 24;
const PRODUCT_DETAIL_CONCURRENCY = 4;
const ASSET_DOWNLOAD_CONCURRENCY = 4;

export type UniversalCollection = {
  id: string;
  title: string;
  handle: string;
  url: string;
  products_count: number;
  image: { src: string; alt?: string | null } | null;
  source: "woocommerce" | "sitemap" | "navigation" | "page";
};

export type UniversalProductSummary = {
  id: string;
  title: string;
  handle: string;
  url: string;
  collectionHandle: string;
  product_type?: string | undefined;
  vendor?: string | undefined;
  priceText?: string | undefined;
  priceCents?: number | null | undefined;
  images: Array<{ src: string; alt?: string | null }>;
};

export type UniversalCollectionProductSelection = {
  collection: UniversalCollection;
  products: UniversalProductSummary[];
};

export type UniversalProductDetail = {
  id: string;
  title: string;
  handle: string;
  url: string;
  type?: string | undefined;
  vendor?: string | undefined;
  description?: string | undefined;
  sku?: string | undefined;
  price?: number | null | undefined;
  priceText?: string | undefined;
  images: Array<{ url: string; alt?: string }>;
  videos: Array<{ url: string; poster?: string; label: string }>;
  /** Videos that only play inside Vimeo, YouTube or a stream, so there is no file to save. */
  videoLinks?: string[] | undefined;
  /** Other pictures on the page (menus, banners, other products) that were not saved. */
  leftOutImages?: string[] | undefined;
};

export type UniversalDiscoveryPayload = {
  engine: "woocommerce" | "sitemap+html" | "html";
  origin: string;
  siteTitle: string;
  collections: UniversalCollection[];
  initialCollectionHandle?: string | undefined;
  initialProductUrl?: string | undefined;
  directProducts?: UniversalProductSummary[] | undefined;
  /** Set when the store refused this page, so the list comes from its sitemap alone. */
  pageRefusal?: string | undefined;
  /** Pause the store's robots.txt asks for between page visits. */
  crawlDelaySeconds?: number | undefined;
};

export type UniversalProductsResponse = {
  products: UniversalProductSummary[];
  hasMore: boolean;
  nextPageUrl?: string | undefined;
  /** The page has a "View More" button that only works in a browser, so this list is not complete. */
  hasHiddenProducts?: boolean | undefined;
  totalEstimated?: number;
};

export type UniversalProductAsset = {
  url: string;
  path: string;
  label: string;
  kind: "image" | "video";
};

const NON_CATALOG_SEGMENTS = new Set([
  "",
  "about",
  "about-us",
  "account",
  "admin",
  "api",
  "articles",
  "assets",
  "basket",
  "bespoke",
  "blog",
  "blogs",
  "cart",
  "checkout",
  "contact",
  "contact-us",
  "cookies",
  "contact-request",
  "customer",
  "customer-reviews",
  "customer-support",
  "delivery",
  "editorial",
  "education",
  "education-guide",
  "explore",
  "faq",
  "faqs",
  "help",
  "journal",
  "legal",
  "login",
  "logout",
  "media",
  "news",
  "oauth",
  "pages",
  "policies",
  "policy",
  "privacy",
  "privacy-policy",
  "refund",
  "register",
  "resizing-care",
  "returns",
  "reviews",
  "rss",
  "search",
  "shipping",
  "shipping-returns",
  "sitemap",
  "store-locator",
  "stories",
  "support",
  "terms",
  "terms-and-conditions",
  "track",
  "trade",
  "warranty",
  "wishlist",
  "wp-admin",
  "wp-content",
  "wp-includes",
  "wp-json",
]);

const GENERIC_CATEGORY_ROOTS = new Set([
  "collection",
  "collections",
  "category",
  "categories",
  "product-category",
  "shop",
  "store",
  "catalog",
  "c",
  "cat",
  "p",
  "product",
  "products",
  "product-page",
  "item",
  "items",
  "dp",
]);

/** First path part of addresses like /product/oval-ring. */
const PRODUCT_ROOTS = new Set(["product", "products", "product-page", "item", "items", "p", "dp"]);

/** Middle path part of addresses like /oval-ring/pid/SKU123 or /shop/p/oval-ring. */
const PRODUCT_MARKERS = new Set(["pid", "hid", "p", "dp", "prd", "prod", "sku"]);

/** Pages that list everything the store sells. */
const LISTING_ROOTS = new Set(["shop", "store", "catalog", "products", "all-products", "shop-all"]);

const ALL_PRODUCTS_HANDLE = "all-products";
const PRODUCT_ID_PARAM = /^(?:id|pid|prod(?:uct)?_?id|products?_id|product|item_?(?:id)?|sku)$/i;
const CATEGORY_ID_PARAM = /^(?:cat|cat_?id|category|category_?id|cid|path)$/i;
const TRACKING_PARAM = /^(?:utm_\w+|gclid|fbclid|msclkid|ref|source|customqueryid|queryid)$/i;
const SCRIPT_PAGE_PATTERN = /\.(?:php|aspx?|cfm|jsp|do|cgi)$/i;

const VIDEO_EXT_PATTERN = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)(?:[?#]|$)/i;
const IMAGE_EXT_PATTERN = /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp|tiff?)(?:[?#]|$)/i;
const NON_MEDIA_PATH_PATTERN =
  /\.(?:svg|ico|css|js|mjs|woff2?|ttf|eot|json|xml|pdf|txt|zip|mp3|wav)$/i;
const UI_JUNK_IMAGE_PATTERN =
  /(?:^|\/|_|-)(?:logo|favicon|sprite|placeholder|spinner|loader|pixel|spacer|1x1|arrow|chevron|whatsapp|instagram|facebook|twitter|pinterest|tiktok|youtube)(?:[-_./]|$)/i;
/** Players that stream a video inside their own page instead of offering a file. */
const VIDEO_PLAYER_PATTERN =
  /https?:\/\/(?:player\.vimeo\.com\/video\/\d+(?:\?h=\w+)?|(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/[\w-]{6,})/gi;

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

export function stripTags(htmlFragment: string): string {
  return decodeHtml(htmlFragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function readAttr(tag: string, attrName: string): string | null {
  // The name must start fresh, so that asking for "src" never answers with "data-src".
  const regex = new RegExp(
    `(?:^|[\\s"'/])${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`,
    "i",
  );
  const match = tag.match(regex);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function titleFromSlug(slug: string): string {
  const words = slug
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .split(/[-_]+/)
    .filter(Boolean);
  if (words.length === 0) return "Collection";
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function resolveHttpsUrl(raw: string, base: URL): string | null {
  const cleaned = decodeHtml(raw)
    .trim()
    .replace(/^['"]|['"]$/g, "");
  if (
    !cleaned ||
    cleaned.startsWith("#") ||
    cleaned.startsWith("data:") ||
    cleaned.startsWith("blob:") ||
    cleaned.startsWith("javascript:") ||
    cleaned.startsWith("mailto:") ||
    cleaned.startsWith("tel:")
  ) {
    return null;
  }
  try {
    const resolved = new URL(cleaned.startsWith("//") ? `https:${cleaned}` : cleaned, base);
    // Old pages still write http:// for files that the store also serves over HTTPS.
    if (resolved.protocol === "http:" && !resolved.port) resolved.protocol = "https:";
    if (resolved.protocol !== "https:") return null;
    resolved.hash = "";
    return resolved.toString();
  } catch {
    return null;
  }
}

/** Relative links count from the page's <base> address when it sets one. */
function getDocumentBase(html: string, pageUrl: URL): URL {
  const baseTag = html.match(/<base\b[^>]*>/i)?.[0];
  const href = baseTag ? readAttr(baseTag, "href") : null;
  const resolved = href ? resolveHttpsUrl(href, pageUrl) : null;
  return resolved ? new URL(resolved) : pageUrl;
}

/** Treats store.com and www.store.com as the same store. */
export function isSameSite(a: string, b: string): boolean {
  try {
    const bare = (value: string) => new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    return bare(a) === bare(b);
  } catch {
    return false;
  }
}

function canonicalUrlKey(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    u.hash = "";
    u.search = "";
    u.pathname = u.pathname.replace(/\/+$/, "") || "/";
    return u.toString().toLowerCase();
  } catch {
    return urlStr.toLowerCase();
  }
}

/**
 * Drops filters and tracking from a product address, but keeps them on stores where the
 * product is only told apart by a parameter, such as /item.php?id=12.
 */
function cleanProductUrl(raw: string): string {
  const url = new URL(raw);
  const needsParams =
    SCRIPT_PAGE_PATTERN.test(url.pathname) ||
    url.pathname === "/" ||
    Array.from(url.searchParams.keys()).some((key) => PRODUCT_ID_PARAM.test(key));
  if (!needsParams) {
    url.search = "";
  } else {
    for (const key of Array.from(url.searchParams.keys())) {
      if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
    }
  }
  return url.toString();
}

function productKey(raw: string): string {
  try {
    const url = new URL(cleanProductUrl(raw));
    const search = url.search;
    return `${canonicalUrlKey(url.toString())}${search}`.toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function parseSrcset(srcset: string): Array<{ url: string; score: number }> {
  const entries: Array<{ url: string; score: number }> = [];
  let rest = srcset;
  while (rest) {
    rest = rest.replace(/^[\s,]+/, "");
    // Addresses may hold commas themselves, so an entry ends at a space, not at a comma.
    let url = rest.match(/^\S+/)?.[0];
    if (!url) break;
    rest = rest.slice(url.length);
    let descriptor = "";
    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
    } else {
      descriptor = rest.match(/^[^,]*/)?.[0] ?? "";
      rest = rest.slice(descriptor.length);
    }
    const size = descriptor.trim().match(/^(\d+(?:\.\d+)?)([wx])/i);
    const amount = size?.[1] ? Number.parseFloat(size[1]) : 0;
    const score = !size ? 1 : size[2]?.toLowerCase() === "x" ? Math.round(amount * 1000) : amount;
    if (!url.startsWith("data:")) entries.push({ url, score });
  }
  return entries;
}

function pickBestSrcsetCandidate(srcset: string): string | null {
  const entries = parseSrcset(srcset).sort((a, b) => b.score - a.score);
  return entries[0]?.url ?? null;
}

const FULL_SIZE_IMAGE_ATTRS = [
  "data-zoom-image",
  "data-large_image",
  "data-large-image",
  "data-zoom-src",
  "data-zoom",
];
const LATE_IMAGE_ATTRS = ["data-original", "data-lazy-src", "data-lazy", "data-src", "data-image"];

/** Best address of an <img>, whichever of the usual late-loading attributes the store uses. */
function readBestImageUrl(tag: string, base: URL): string | null {
  const looksLikeAddress = (value: string | null) => Boolean(value && /[/.]/.test(value));
  const candidates = [
    ...FULL_SIZE_IMAGE_ATTRS.map((name) => readAttr(tag, name)).filter(looksLikeAddress),
    pickBestSrcsetCandidate(readAttr(tag, "data-srcset") ?? ""),
    pickBestSrcsetCandidate(readAttr(tag, "srcset") ?? ""),
    ...LATE_IMAGE_ATTRS.map((name) => readAttr(tag, name)).filter(looksLikeAddress),
    readAttr(tag, "src"),
  ];
  for (const candidate of candidates) {
    const resolved = candidate ? resolveHttpsUrl(candidate, base) : null;
    if (resolved) return unwrapResizedImage(resolved);
  }
  return null;
}

/** Next.js serves every photo from one address, with the real one in ?url=. */
function unwrapResizedImage(raw: string): string {
  const url = new URL(raw);
  if (!/^\/_(?:next|vercel)\/image\/?$/.test(url.pathname)) return raw;
  const inner = url.searchParams.get("url");
  return (inner && resolveHttpsUrl(inner, url)) || raw;
}

const FULL_SIZE_WIDTH_HINT = 3000;

/**
 * Strips trailing responsive resolution tokens (`-480.jpg`, `-960.jpg`, `-1600.jpg`, `_800x800.jpg`, `?width=...`)
 * so multiple responsive sizes of the exact same photo deduplicate cleanly to the highest resolution one.
 */
function canonicalImageVariantStem(rawUrl: string): { stem: string; widthHint: number } {
  try {
    const u = new URL(rawUrl);
    let widthHint =
      Number.parseInt(u.searchParams.get("width") ?? u.searchParams.get("w") ?? "0", 10) || 0;
    const pathNoExt = u.pathname.replace(/\.[^./]+$/, "");
    const trailingRes = pathNoExt.match(/[-_](\d{3,4})(?:x\d{3,4})?(?:@[23]x)?$/i);
    if (trailingRes?.[1]) {
      widthHint = Math.max(widthHint, Number.parseInt(trailingRes[1], 10));
    }
    const stemPath = pathNoExt
      .replace(
        /[-_](?:1600|1440|1280|1200|1080|1024|960|800|768|720|640|600|480|400|320|300|240|150)(?:x\d{2,4})?(?:@[23]x)?$/i,
        "",
      )
      .replace(/_(?:pico|icon|thumb|small|compact|medium|large|grande|master)$/i, "")
      // Magento keeps each size of a photo in its own cache folder.
      .replace(/\/cache\/[^/]+\//i, "/");
    // Without a file name, the parameters are what tells two photos apart.
    if (!IMAGE_EXT_PATTERN.test(u.pathname)) {
      for (const key of ["width", "w", "height", "h", "quality", "q", "dpr", "fit", "auto"]) {
        u.searchParams.delete(key);
      }
    } else {
      u.search = "";
    }
    return {
      stem: `${u.origin}${stemPath}${u.search}`.toLowerCase(),
      widthHint: widthHint || FULL_SIZE_WIDTH_HINT,
    };
  } catch {
    return { stem: rawUrl.toLowerCase(), widthHint: 0 };
  }
}

function schemaTypes(node: Record<string, unknown>): string[] {
  const raw = node["@type"];
  return (Array.isArray(raw) ? raw : [raw]).map((type) =>
    String(type ?? "")
      .replace(/^https?:\/\/schema\.org\//i, "")
      .toLowerCase(),
  );
}

function isProductNode(node: Record<string, unknown>): boolean {
  return schemaTypes(node).some((type) => type === "product" || type === "productgroup");
}

function schemaImageUrls(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(schemaImageUrls);
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const url = rec["contentUrl"] ?? rec["url"];
    return typeof url === "string" ? [url] : [];
  }
  return [];
}

function extractJsonLdObjects(html: string): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const regex =
    /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;

  const visit = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node === "object") {
      const rec = node as Record<string, unknown>;
      if (rec["@type"]) results.push(rec);
      if (Array.isArray(rec["@graph"])) visit(rec["@graph"]);
      if (rec["mainEntity"]) visit(rec["mainEntity"]);
    }
  };

  for (const match of html.matchAll(regex)) {
    const body = match[1]?.trim();
    if (!body) continue;
    try {
      visit(JSON.parse(body) as unknown);
    } catch {
      try {
        // Many stores leave raw line breaks inside descriptions, which strict JSON refuses.
        visit(JSON.parse(body.replace(/\s+/g, " ")) as unknown);
      } catch {
        // Skip malformed JSON-LD script blocks on external websites.
      }
    }
  }
  return results;
}

function parsePriceToCents(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.round(raw * 100);
  }
  if (typeof raw === "string") {
    const numeric = Number.parseFloat(raw.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(numeric) && numeric > 0) {
      return Math.round(numeric * 100);
    }
  }
  return null;
}

export function parseSitemapXmlUrls(xml: string): {
  sitemapIndexUrls: string[];
  pageUrls: string[];
  /** One-level .html pages listed with photos: how Magento lists its products. */
  flatProductUrls: string[];
} {
  const sitemapIndexUrls: string[] = [];
  const pageUrls: string[] = [];
  const flatProductUrls: string[] = [];

  for (const block of xml.matchAll(/<sitemap\b[^>]*>[\s\S]*?<\/sitemap>/gi)) {
    const loc = block[0].match(/<loc[^>]*>([\s\S]*?)<\/loc>/i)?.[1];
    if (loc) sitemapIndexUrls.push(readSitemapLoc(loc));
  }
  for (const block of xml.matchAll(/<url\b[^>]*>[\s\S]*?<\/url>/gi)) {
    const loc = block[0].match(/<loc[^>]*>([\s\S]*?)<\/loc>/i)?.[1];
    if (!loc) continue;
    const pageUrl = readSitemapLoc(loc);
    pageUrls.push(pageUrl);
    if (/^https?:\/\/[^/]+\/[^/]+\.html$/i.test(pageUrl) && /<image:image\b/i.test(block[0])) {
      flatProductUrls.push(pageUrl);
    }
  }
  if (sitemapIndexUrls.length === 0 && pageUrls.length === 0) {
    for (const m of xml.matchAll(/<loc[^>]*>([\s\S]*?)<\/loc>/gi)) {
      const loc = readSitemapLoc(m[1] ?? "");
      if (!loc) continue;
      if (/\.xml(?:[?#]|$)/i.test(loc)) sitemapIndexUrls.push(loc);
      else pageUrls.push(loc);
    }
  }
  return { sitemapIndexUrls, pageUrls, flatProductUrls };
}

function readSitemapLoc(raw: string): string {
  return decodeHtml(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
}

/** Tells from its address what a sitemap file lists. */
export function classifySitemapUrl(
  sitemapUrl: string,
): "product" | "category" | "editorial" | "other" {
  const name = sitemapUrl.replace(/^https?:\/\/[^/]+/i, "");
  if (/categor|product_cat|collection|department/i.test(name)) return "category";
  if (/brand|vendor|manufactur|product_tag/i.test(name)) return "other";
  // The word "sitemap" itself contains "item", so that one has to stand on its own.
  if (/product|(?:^|[/_-])items?(?![a-z])/i.test(name)) return "product";
  if (/blog|post|news|article|author|journal|stor(?:y|ies)|tag/i.test(name)) return "editorial";
  return "other";
}

function stripPageExtension(segment: string): string {
  return segment.replace(/\.(?:html?|php|aspx?)$/i, "");
}

function isLocaleSegment(segment: string): boolean {
  return (
    /^[a-z]{2}(?:[-_][a-z]{2})?$/i.test(segment) &&
    !GENERIC_CATEGORY_ROOTS.has(segment.toLowerCase())
  );
}

type ClassifiedPath = {
  categorySlug: string;
  categoryTitle: string;
  isLikelyProduct: boolean;
  /** The address itself says "product", so no other hint is needed. */
  isCertainProduct: boolean;
  /** Address to open for the category when the store never links to it directly. */
  categoryPath: string;
  productSlug?: string;
};

function classifyPathCategory(pathname: string): ClassifiedPath | null {
  const all = pathname.split("/").filter(Boolean);
  const locale = all.length > 1 && isLocaleSegment(all[0] ?? "") ? `/${all[0]}` : "";
  const segments = locale ? all.slice(1) : all;
  if (segments.length === 0) return null;

  const first = stripPageExtension(segments[0] ?? "").toLowerCase();
  if (NON_CATALOG_SEGMENTS.has(first) || NON_MEDIA_PATH_PATTERN.test(pathname)) return null;

  const tailSlug = stripPageExtension(segments[segments.length - 1] ?? "");
  const allProducts = (productSlug: string): ClassifiedPath => ({
    categorySlug: ALL_PRODUCTS_HANDLE,
    categoryTitle: "All Products",
    isLikelyProduct: true,
    isCertainProduct: true,
    categoryPath: "/",
    productSlug,
  });

  // e.g. /oval-ring/pid/SKU123 (name before the marker) or /shop/p/oval-ring (name after it)
  const marker = segments.findIndex(
    (part, index) => index > 0 && PRODUCT_MARKERS.has(part.toLowerCase()),
  );
  if (marker > 0 && segments[marker + 1]) {
    const before = segments[marker - 1] ?? "";
    return allProducts(GENERIC_CATEGORY_ROOTS.has(before.toLowerCase()) ? tailSlug : before);
  }

  // e.g. /collections/rings/products/oval OR /category/rings/item
  if (GENERIC_CATEGORY_ROOTS.has(first)) {
    if (segments.length === 1) {
      if (!LISTING_ROOTS.has(first)) return null;
      return {
        categorySlug: ALL_PRODUCTS_HANDLE,
        categoryTitle: "All Products",
        isLikelyProduct: false,
        isCertainProduct: false,
        categoryPath: pathname,
      };
    }
    if (PRODUCT_ROOTS.has(first)) return allProducts(tailSlug);
    const categorySlug = safeAssetName(stripPageExtension(segments[1] ?? "catalog"));
    if (NON_CATALOG_SEGMENTS.has(categorySlug)) return null;
    const isLikelyProduct = segments.length >= 3 && !/^page$/i.test(segments[2] ?? "");
    return {
      categorySlug,
      categoryTitle: titleFromSlug(segments[1] ?? categorySlug),
      isLikelyProduct,
      isCertainProduct: isLikelyProduct && PRODUCT_ROOTS.has((segments[2] ?? "").toLowerCase()),
      categoryPath: `${locale}/${segments[0]}/${segments[1]}/`,
      ...(segments.length >= 3 ? { productSlug: tailSlug } : {}),
    };
  }

  // e.g. /rings/ or /rings/quill-emerald-cut-solitaire-vr260001/
  const isLikelyProduct = segments.length >= 2 && (segments[1] ?? "").toLowerCase() !== "page";
  return {
    categorySlug: safeAssetName(first),
    categoryTitle: titleFromSlug(first),
    isLikelyProduct,
    isCertainProduct: false,
    categoryPath: `${locale}/${segments[0]}/`,
    ...(isLikelyProduct ? { productSlug: tailSlug } : {}),
  };
}

/** Like classifyPathCategory, but also understands /list.php?cat=3 and /item.php?id=12. */
function classifyCatalogUrl(url: URL): ClassifiedPath | null {
  const keys = Array.from(url.searchParams.keys());
  if (!SCRIPT_PAGE_PATTERN.test(url.pathname) || keys.length === 0) {
    return classifyPathCategory(url.pathname);
  }
  const script = stripPageExtension(url.pathname.split("/").pop() ?? "").toLowerCase();
  if (NON_CATALOG_SEGMENTS.has(script)) return null;
  const isListScript = /cat|list|collection|shop/.test(script);
  if (!isListScript && keys.some((key) => PRODUCT_ID_PARAM.test(key))) {
    const id = keys.find((key) => PRODUCT_ID_PARAM.test(key)) ?? "id";
    return {
      categorySlug: ALL_PRODUCTS_HANDLE,
      categoryTitle: "All Products",
      isLikelyProduct: true,
      isCertainProduct: true,
      categoryPath: "/",
      productSlug: `${script}-${url.searchParams.get(id) ?? ""}`,
    };
  }
  const categoryKey = keys.find((key) => CATEGORY_ID_PARAM.test(key) || PRODUCT_ID_PARAM.test(key));
  if (!categoryKey) return null;
  const slug = safeAssetName(`${script}-${url.searchParams.get(categoryKey) ?? ""}`);
  return {
    categorySlug: slug,
    categoryTitle: titleFromSlug(slug),
    isLikelyProduct: false,
    isCertainProduct: false,
    categoryPath: `${url.pathname}${url.search}`,
  };
}

function productSlugFromUrl(url: URL): string {
  const segments = url.pathname.split("/").filter(Boolean);
  return (
    classifyCatalogUrl(url)?.productSlug ||
    stripPageExtension(segments[segments.length - 1] ?? "") ||
    "product"
  );
}

/** True when this page shows one product, not a list of them. */
function isProductPage(
  html: string,
  pageUrl: URL,
  jsonLdNodes: Array<Record<string, unknown>>,
): boolean {
  if (pageUrl.pathname === "/" && !pageUrl.search) return false;
  const productNodes = jsonLdNodes.filter(isProductNode);
  if (productNodes.length > 0) {
    if (jsonLdNodes.some((node) => schemaTypes(node).includes("itemlist"))) {
      return Boolean(classifyCatalogUrl(pageUrl)?.isCertainProduct);
    }
    const names = new Set(productNodes.map((node) => String(node["name"] ?? "")));
    return names.size === 1 || Boolean(classifyCatalogUrl(pageUrl)?.isCertainProduct);
  }
  return /<meta[^>]*og:type["'][^>]*content\s*=\s*["'](?:og:)?product["']/i.test(html);
}

export type WpStoreCategoryInput = {
  id: number;
  name: string;
  slug: string;
  count?: number;
  image?: { src?: string; alt?: string } | null;
};

export function extractCollectionsFromSiteData(input: {
  origin: string;
  targetUrl: string;
  html: string;
  sitemapUrls: string[];
  /** Addresses the store's own sitemaps list as products. */
  sitemapProductUrls?: string[];
  /** Addresses the store's own sitemaps list as categories. */
  sitemapCategoryUrls?: string[];
  wpCategories?: WpStoreCategoryInput[];
}): {
  engine: "woocommerce" | "sitemap+html" | "html";
  siteTitle: string;
  collections: UniversalCollection[];
  initialCollectionHandle?: string;
  initialProductUrl?: string;
} {
  const pageUrl = new URL(input.targetUrl);
  const baseUrl = getDocumentBase(input.html, pageUrl);
  const originUrl = new URL(input.origin);
  const titleMatch = input.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const siteTitle =
    (titleMatch?.[1] ? decodeHtml(titleMatch[1]).replace(/\s+/g, " ").trim() : "") ||
    originUrl.hostname.replace(/^www\./, "");

  // 1. Analyze JSON-LD on the target page (detect if user pasted a Product page or Collection page directly)
  const jsonLdNodes = extractJsonLdObjects(input.html);
  const targetIsProduct = isProductPage(input.html, pageUrl, jsonLdNodes);

  // 2. WooCommerce Store API categories take priority when available
  if (input.wpCategories && input.wpCategories.length > 0) {
    const usable = input.wpCategories.filter((cat) => (cat.count ?? 0) > 0);
    const wcCollections: UniversalCollection[] = usable.map((cat) => ({
      id: `wc:${cat.id}`,
      title: decodeHtml(cat.name),
      handle: `wc:${cat.id}`,
      url: `${input.origin}/product-category/${encodeURIComponent(cat.slug)}/`,
      products_count: cat.count ?? 0,
      image: cat.image?.src ? { src: cat.image.src, alt: cat.image.alt ?? cat.name } : null,
      source: "woocommerce",
    }));
    if (wcCollections.length > 0) {
      const pathParts = pageUrl.pathname.toLowerCase().split("/").filter(Boolean);
      const targetIndex = usable.findIndex((cat) => pathParts.includes(cat.slug.toLowerCase()));
      const initialHandle = (wcCollections[targetIndex] ?? wcCollections[0])?.handle;
      return {
        engine: "woocommerce",
        siteTitle,
        collections: wcCollections,
        ...(initialHandle ? { initialCollectionHandle: initialHandle } : {}),
        ...(targetIsProduct ? { initialProductUrl: input.targetUrl } : {}),
      };
    }
  }

  // 3. Collect category groups from XML sitemaps + target page anchors
  type Group = {
    handle: string;
    title: string;
    url: string;
    urlIsConfirmed: boolean;
    productUrls: Set<string>;
    image: string | null;
    source: UniversalCollection["source"];
    isListed: boolean;
  };
  const groupedUrls = new Map<string, Group>();

  const ensureGroup = (
    handle: string,
    title: string,
    url: string,
    source: UniversalCollection["source"],
  ): Group => {
    let group = groupedUrls.get(handle);
    if (!group) {
      group = {
        handle,
        title,
        url,
        urlIsConfirmed: false,
        productUrls: new Set(),
        image: null,
        source,
        isListed: false,
      };
      groupedUrls.set(handle, group);
    }
    return group;
  };
  const confirmGroupUrl = (group: Group, url: string) => {
    group.isListed = true;
    if (!group.urlIsConfirmed) {
      group.url = url;
      group.urlIsConfirmed = true;
    }
  };
  const addProduct = (url: URL, known: ClassifiedPath | null, source: Group["source"]) => {
    const inCategory = known?.isLikelyProduct ? known : null;
    const group = ensureGroup(
      inCategory?.categorySlug ?? ALL_PRODUCTS_HANDLE,
      inCategory?.categoryTitle ?? "All Products",
      `${input.origin}${inCategory?.categoryPath ?? "/"}`,
      source,
    );
    group.productUrls.add(productKey(url.toString()));
    return group;
  };

  const parseStoreUrl = (raw: string): URL | null => {
    const resolved = resolveHttpsUrl(raw, originUrl);
    return resolved && isSameSite(resolved, input.origin) ? new URL(resolved) : null;
  };
  const productKeys = new Set((input.sitemapProductUrls ?? []).map(productKey));

  for (const rawUrl of input.sitemapProductUrls ?? []) {
    const parsed = parseStoreUrl(rawUrl);
    if (!parsed || parsed.pathname === "/") continue;
    const classified = classifyCatalogUrl(parsed);
    if (
      classified &&
      !classified.isLikelyProduct &&
      LISTING_ROOTS.has(parsed.pathname.replace(/\//g, ""))
    ) {
      continue;
    }
    addProduct(parsed, classified, "sitemap");
  }

  const addCategory = (url: URL, title: string, source: Group["source"]): Group | null => {
    const classified = classifyCatalogUrl(url);
    // An address that ends in a bare number is a later page of a list, such as /new-in/3.
    if (!classified || /\/\d+\/?$/.test(url.pathname)) return null;
    // A deeper category such as /bestseller/rings gets a name of its own.
    const handle = classified.isLikelyProduct
      ? safeAssetName(
          url.pathname
            .split("/")
            .filter((part) => part && !GENERIC_CATEGORY_ROOTS.has(part.toLowerCase()))
            .map(stripPageExtension)
            .join("-"),
        )
      : classified.categorySlug;
    const fallbackTitle = classified.isLikelyProduct
      ? titleFromSlug(classified.productSlug ?? handle)
      : classified.categoryTitle;
    const group = ensureGroup(handle, title || fallbackTitle, url.toString(), source);
    confirmGroupUrl(group, url.toString());
    return group;
  };

  for (const rawUrl of input.sitemapCategoryUrls ?? []) {
    const parsed = parseStoreUrl(rawUrl);
    if (parsed && !productKeys.has(productKey(rawUrl))) addCategory(parsed, "", "sitemap");
  }

  for (const rawUrl of input.sitemapUrls) {
    const parsed = parseStoreUrl(rawUrl);
    if (!parsed || productKeys.has(productKey(rawUrl))) continue;
    const classified = classifyCatalogUrl(parsed);
    if (!classified) continue;
    if (classified.isLikelyProduct) {
      addProduct(parsed, classified, "sitemap");
    } else {
      const group = ensureGroup(
        classified.categorySlug,
        classified.categoryTitle,
        parsed.toString(),
        "sitemap",
      );
      if (!group.urlIsConfirmed) {
        group.url = parsed.toString();
        group.urlIsConfirmed = true;
      }
    }
  }

  // Discover category links and images from HTML navigation / category tiles
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of input.html.matchAll(anchorRegex)) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    const rawHref = readAttr(attrs, "href");
    if (!rawHref) continue;

    const resolved = resolveHttpsUrl(rawHref, baseUrl);
    if (!resolved || !isSameSite(resolved, input.origin)) continue;
    const parsed = new URL(resolved);
    const classified = classifyCatalogUrl(parsed);
    if (!classified) continue;
    const isProduct = classified.isCertainProduct || productKeys.has(productKey(resolved));
    // Filtered views of a category, such as ?in_stock=yes, are not categories of their own.
    if (parsed.search && !isProduct && !SCRIPT_PAGE_PATTERN.test(parsed.pathname)) continue;

    const imgTag = inner.match(/<img\b[^>]*>/i)?.[0];
    const imageCandidate = imgTag ? readBestImageUrl(imgTag, baseUrl) : null;
    const anchorImage =
      imageCandidate && !UI_JUNK_IMAGE_PATTERN.test(imageCandidate) ? imageCandidate : null;

    if (isProduct || classified.isLikelyProduct) {
      const group = addProduct(
        parsed,
        classified,
        input.sitemapUrls.length > 0 ? "sitemap" : "navigation",
      );
      if (!group.image && anchorImage) group.image = anchorImage;
    } else {
      const linkText = stripTags(inner);
      const usableText = linkText.length >= 2 && linkText.length <= 42 ? linkText : "";
      const group = addCategory(parsed, usableText, "navigation");
      if (!group) continue;
      group.source = "navigation";
      if (!group.image && anchorImage) group.image = anchorImage;
      // Upgrade title if navigation gave a nicer label than slug
      if (usableText && usableText.length <= 36 && group.handle !== ALL_PRODUCTS_HANDLE) {
        group.title = usableText;
      }
    }
  }

  let collections: UniversalCollection[] = Array.from(groupedUrls.values())
    .filter((entry) => entry.productUrls.size > 0 || entry.isListed)
    .map((entry) => ({
      id: entry.handle,
      title: entry.title,
      handle: entry.handle,
      url: entry.url,
      products_count: entry.productUrls.size,
      image: entry.image ? { src: entry.image, alt: entry.title } : null,
      source: entry.source,
    }))
    .sort((a, b) => b.products_count - a.products_count || a.title.localeCompare(b.title));

  // If the user entered a specific collection URL (or nested URL), make sure it's represented & selected
  const targetPathname = pageUrl.pathname.replace(/\/+$/, "") || "/";
  let initialCollectionHandle: string | undefined;

  if (targetPathname !== "/" && !targetIsProduct) {
    const targetInfo = classifyCatalogUrl(pageUrl);
    const matched =
      collections.find((c) => productKey(c.url) === productKey(input.targetUrl)) ??
      (targetInfo && !targetInfo.isLikelyProduct
        ? collections.find((c) => c.handle === targetInfo.categorySlug)
        : undefined);
    if (matched) {
      initialCollectionHandle = matched.handle;
    } else {
      const customHandle = safeAssetName(
        pageUrl.pathname.split("/").filter(Boolean).join("-") || "selected-collection",
      );
      const customCol: UniversalCollection = {
        id: customHandle,
        title: titleFromSlug(pageUrl.pathname.split("/").filter(Boolean).pop() ?? siteTitle),
        handle: customHandle,
        url: input.targetUrl,
        products_count: 0,
        image: null,
        source: "page",
      };
      collections = [customCol, ...collections.filter((c) => c.handle !== customHandle)];
      initialCollectionHandle = customHandle;
    }
  }

  if (collections.length === 0) {
    collections = [
      {
        id: "catalog-page",
        title: siteTitle,
        handle: "catalog-page",
        url: input.targetUrl,
        products_count: 0,
        image: null,
        source: "page",
      },
    ];
    initialCollectionHandle = "catalog-page";
  }

  if (!initialCollectionHandle) {
    const targetCategory = targetIsProduct ? classifyCatalogUrl(pageUrl)?.categorySlug : undefined;
    // Open a real category first: "All Products" often has no photos until each page is read.
    initialCollectionHandle = (
      collections.find((c) => c.handle === targetCategory) ??
      collections.find((c) => c.handle !== ALL_PRODUCTS_HANDLE && c.source === "navigation") ??
      collections[0]
    )?.handle;
  }

  return {
    engine: input.sitemapUrls.length + productKeys.size > 0 ? "sitemap+html" : "html",
    siteTitle,
    collections,
    ...(initialCollectionHandle ? { initialCollectionHandle } : {}),
    ...(targetIsProduct ? { initialProductUrl: input.targetUrl } : {}),
  };
}

/** Lists one page of products straight from the store's sitemap. */
export function listSitemapProducts(input: {
  collectionHandle: string;
  collectionUrl: string;
  sitemapUrls: string[];
  sitemapProductUrls?: string[];
  page?: number;
  pageSize?: number;
}): { products: UniversalProductSummary[]; hasMore: boolean } {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = input.pageSize ?? UNIVERSAL_PAGE_SIZE;
  const known = new Set((input.sitemapProductUrls ?? []).map(productKey));
  const wantsAll = input.collectionHandle === ALL_PRODUCTS_HANDLE;
  const folder = new URL(input.collectionUrl).pathname
    .replace(/\/+$/, "")
    .replace(/\.html?$/i, "")
    .toLowerCase();

  const matching = new Map<string, URL>();
  for (const raw of [...(input.sitemapProductUrls ?? []), ...input.sitemapUrls]) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    const key = productKey(raw);
    const classified = classifyCatalogUrl(url);
    const isKnown = known.has(key) && url.pathname !== "/";
    if (!isKnown && !classified?.isLikelyProduct) continue;
    if (isKnown && classified && !classified.isLikelyProduct) {
      if (LISTING_ROOTS.has(url.pathname.replace(/\//g, ""))) continue;
    }
    const inFolder = folder !== "" && url.pathname.toLowerCase().startsWith(`${folder}/`);
    const inGroup = classified?.isLikelyProduct
      ? classified.categorySlug === input.collectionHandle
      : false;
    if (wantsAll ? isKnown || inGroup : inFolder || inGroup) matching.set(key, url);
  }

  const start = (page - 1) * pageSize;
  const products = Array.from(matching.entries())
    .slice(start, start + pageSize)
    .map(([key, url]) => {
      const slug = productSlugFromUrl(url);
      return {
        id: key,
        title: titleFromSlug(slug),
        handle: safeAssetName(slug),
        url: cleanProductUrl(url.toString()),
        collectionHandle: input.collectionHandle,
        images: [],
      };
    });
  return { products, hasMore: start + pageSize < matching.size };
}

export function extractCollectionProductsFromHtml(input: {
  html: string;
  pageUrl: string;
  collectionHandle: string;
  sitemapUrls?: string[];
  sitemapProductUrls?: string[];
  page?: number;
  pageSize?: number;
}): {
  products: UniversalProductSummary[];
  hasMore: boolean;
  nextPageUrl?: string;
  hasHiddenProducts?: boolean;
} {
  const pageUrl = new URL(input.pageUrl);
  const baseUrl = getDocumentBase(input.html, pageUrl);
  const page = Math.max(1, input.page ?? 1);
  const pageKey = productKey(input.pageUrl);

  const byUrl = new Map<string, UniversalProductSummary>();

  const upsertProduct = (candidate: {
    url: string;
    title: string;
    imageSrc?: string | null;
    priceCents?: number | null;
  }) => {
    const key = productKey(candidate.url);
    if (key === pageKey) return;
    const url = new URL(cleanProductUrl(candidate.url));
    const slug = productSlugFromUrl(url);
    if (NON_CATALOG_SEGMENTS.has(slug.toLowerCase())) return;
    if (/\/page\/\d+\/?$/i.test(url.pathname)) return;

    const existing = byUrl.get(key);
    const slugTitle = titleFromSlug(slug);
    const cleanTitle = decodeHtml(candidate.title).trim() || slugTitle;
    const imageEntry = candidate.imageSrc ? [{ src: candidate.imageSrc, alt: cleanTitle }] : [];

    if (!existing) {
      byUrl.set(key, {
        id: key,
        title: cleanTitle,
        handle: safeAssetName(slug),
        url: url.toString(),
        collectionHandle: input.collectionHandle,
        ...(candidate.priceCents !== undefined ? { priceCents: candidate.priceCents } : {}),
        images: imageEntry,
      });
    } else {
      if (existing.images.length === 0 && imageEntry.length > 0) {
        existing.images = imageEntry;
      }
      if (existing.title === slugTitle && cleanTitle !== existing.title) {
        existing.title = cleanTitle;
      }
      if (!existing.priceCents && candidate.priceCents) existing.priceCents = candidate.priceCents;
    }
  };

  // 1. JSON-LD ItemList / Product cards
  for (const node of extractJsonLdObjects(input.html)) {
    if (schemaTypes(node).includes("itemlist") && Array.isArray(node["itemListElement"])) {
      for (const el of node["itemListElement"] as Array<Record<string, unknown>>) {
        const item = el["item"];
        const innerItem = item && typeof item === "object" ? (item as Record<string, unknown>) : el;
        const rawUrl =
          typeof item === "string"
            ? item
            : String(innerItem["url"] ?? el["url"] ?? innerItem["@id"] ?? "");
        const resolved = resolveHttpsUrl(rawUrl, baseUrl);
        if (!resolved || !isSameSite(resolved, input.pageUrl)) continue;
        const image = schemaImageUrls(innerItem["image"])[0];
        upsertProduct({
          url: resolved,
          title: String(innerItem["name"] ?? el["name"] ?? ""),
          imageSrc: image ? resolveHttpsUrl(image, baseUrl) : null,
        });
      }
    }
    if (isProductNode(node) && typeof node["url"] === "string") {
      const resolved = resolveHttpsUrl(node["url"], baseUrl);
      if (resolved && isSameSite(resolved, input.pageUrl)) {
        const image = schemaImageUrls(node["image"])[0];
        const offers = Array.isArray(node["offers"])
          ? (node["offers"][0] as Record<string, unknown>)
          : (node["offers"] as Record<string, unknown> | undefined);
        upsertProduct({
          url: resolved,
          title: String(node["name"] ?? ""),
          imageSrc: image ? resolveHttpsUrl(image, baseUrl) : null,
          priceCents: offers ? parsePriceToCents(offers["price"]) : null,
        });
      }
    }
  }

  // 2. HTML product cards. Menus and footers link to categories, so they are left out.
  const knownProducts = new Set((input.sitemapProductUrls ?? []).map(productKey));
  const pageFolder = pageUrl.pathname
    .replace(/\/page\/\d+\/?$/i, "")
    .replace(/\/+$/, "")
    .replace(/\.html?$/i, "")
    .toLowerCase();
  type Card = { url: string; title: string; imageSrc: string | null };
  const certainCards: Card[] = [];
  const likelyCards: Card[] = [];
  const possibleCards: Card[] = [];
  const body = input.html.replace(/<(nav|footer)\b[\s\S]*?<\/\1>/gi, " ");

  for (const match of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    const rawHref = readAttr(attrs, "href");
    const resolved = rawHref ? resolveHttpsUrl(rawHref, baseUrl) : null;
    if (!resolved || !isSameSite(resolved, input.pageUrl)) continue;
    const key = productKey(resolved);
    const parsed = new URL(resolved);
    const classified = classifyCatalogUrl(parsed);
    const isKnown = knownProducts.has(key);
    if (!classified && !isKnown) continue;
    if (key === pageKey || /\/page\/\d+|[?&]paged?=\d+/i.test(resolved)) continue;

    const path = parsed.pathname.toLowerCase();
    const isCertain =
      isKnown ||
      Boolean(classified?.isCertainProduct) ||
      (pageFolder !== "" && path.startsWith(`${pageFolder}/`));

    const imgTag = inner.match(/<img\b[^>]*>/i)?.[0];
    if (!imgTag && !isCertain && !byUrl.has(key)) continue;
    const foundImage = imgTag ? readBestImageUrl(imgTag, baseUrl) : null;
    const isJunkImage = Boolean(foundImage && UI_JUNK_IMAGE_PATTERN.test(foundImage));
    if (isJunkImage && !isCertain) continue;

    const headingMatch = inner.match(
      /<(?:h1|h2|h3|h4|strong|span|p)[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|h4|strong|span|p)>/i,
    );
    const card: Card = {
      url: resolved,
      title:
        (headingMatch?.[1] ? stripTags(headingMatch[1]) : "") ||
        stripTags(inner) ||
        decodeHtml((imgTag && readAttr(imgTag, "alt")) || "").trim() ||
        decodeHtml(readAttr(attrs, "title") ?? readAttr(attrs, "aria-label") ?? "").trim(),
      imageSrc: isJunkImage ? null : foundImage,
    };
    if (isCertain || byUrl.has(key)) certainCards.push(card);
    else if (classified?.isLikelyProduct) likelyCards.push(card);
    else possibleCards.push(card);
  }

  // Trust the clearest kind of card the page has, so banners don't slip in beside real products.
  const cards =
    certainCards.length > 0 || byUrl.size > 0
      ? certainCards
      : likelyCards.length > 0
        ? likelyCards
        : possibleCards;
  for (const card of cards) upsertProduct(card);

  // 3. Pagination link detection
  const nextPageUrl = findNextPageUrl(input.html, baseUrl, page);
  if (byUrl.size > 0) {
    return {
      products: Array.from(byUrl.values()),
      hasMore: Boolean(nextPageUrl),
      ...(nextPageUrl ? { nextPageUrl } : {}),
      ...(!nextPageUrl && hasLoadMoreButton(body) ? { hasHiddenProducts: true } : {}),
    };
  }

  // 4. Fallback to sitemap product URLs when HTML yields none (e.g. client-rendered SPA or sitemap page slicing)
  return listSitemapProducts({
    collectionHandle: input.collectionHandle,
    collectionUrl: input.pageUrl,
    sitemapUrls: input.sitemapUrls ?? [],
    ...(input.sitemapProductUrls ? { sitemapProductUrls: input.sitemapProductUrls } : {}),
    page,
    ...(input.pageSize ? { pageSize: input.pageSize } : {}),
  });
}

function hasLoadMoreButton(html: string): boolean {
  for (const m of html.matchAll(/<(button|a)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    if (
      /^(?:view|load|show|see) more(?: (?:products|items|results))?$/i.test(stripTags(m[2] ?? ""))
    ) {
      return true;
    }
  }
  return false;
}

function findNextPageUrl(html: string, base: URL, page: number): string | undefined {
  for (const tag of html.matchAll(/<(?:link|a)\b[^>]*>/gi)) {
    if (!/\bnext\b/i.test(readAttr(tag[0], "rel") ?? "")) continue;
    const href = readAttr(tag[0], "href");
    const resolved = href ? resolveHttpsUrl(href, base) : null;
    if (resolved) return resolved;
  }
  const next = page + 1;
  const pattern = new RegExp(
    `(?:/page/${next}/?(?:[?#]|$)|[?&](?:page|paged|p|pg|pageNumber)=${next}(?:[&#]|$))`,
    "i",
  );
  for (const tag of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = readAttr(tag[0], "href");
    const resolved = href ? resolveHttpsUrl(href, base) : null;
    if (resolved && pattern.test(resolved)) return resolved;
  }
  return undefined;
}

function readMetaContents(html: string, name: string): string[] {
  const found: string[] = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const prop = readAttr(m[0], "property") ?? readAttr(m[0], "name") ?? "";
    const content = readAttr(m[0], "content");
    if (content && prop.toLowerCase() === name) found.push(decodeHtml(content).trim());
  }
  return found;
}

/** An address of a photo or video file inside a script or an attribute. */
const MEDIA_ADDRESS_PATTERN =
  /(?:https?:)?\/\/[^\s"'<>\\,;(){}[\]|]+?\.(?:jpe?g|png|webp|avif|mp4|webm|mov|m4v)(?:\?[^\s"'<>\\,;(){}[\]|]*)?(?=[\s"'<>\\,;(){}[\]|]|$)/gi;
const MAX_LEFT_OUT_IMAGES = 40;

type ProductPhoto = {
  url: string;
  alt: string;
  /** Description the store wrote for this photo. */
  label: string;
  from: "schema" | "gallery" | "page" | "script" | "elsewhere";
  titleDistance?: number;
  sharesOnlyPage?: boolean;
  /** Place in reading order, for photos that are on the page itself. */
  order?: number;
};

/**
 * Keeps the photos that clearly belong to the product. A page also shows banners, menu pictures and
 * other products, and one missing photo is better than a folder with another product's photos in it.
 */
function pickOwnPhotos(
  photos: ProductPhoto[],
  product: { title: string; codes: string[] },
): { own: ProductPhoto[]; leftOut: ProductPhoto[] } {
  const isNamedAfterProduct = (photo: ProductPhoto) => fileNameHasCode(photo.url, product.codes);
  const isLabelled = (photo: ProductPhoto) => wordOverlap(photo.label, product.title) >= 0.75;
  const onPage = photos.filter((photo) => photo.from === "page" || photo.from === "gallery");

  const own = new Set<ProductPhoto>();
  for (const photo of photos) {
    if (photo.from === "schema" || photo.from === "gallery") own.add(photo);
    else if (photo.from === "page" && (isNamedAfterProduct(photo) || isLabelled(photo))) {
      own.add(photo);
    } else if (photo.from === "script" && isNamedAfterProduct(photo)) own.add(photo);
  }

  // The block that also holds the title is the product's block, even when it has no telling name.
  const nearest = Math.min(...onPage.map((photo) => photo.titleDistance ?? Infinity));
  const hasClearPhotos = Array.from(own).some((photo) => photo.from !== "schema");
  for (const photo of onPage) {
    if (photo.titleDistance === nearest && (!photo.sharesOnlyPage || !hasClearPhotos)) {
      own.add(photo);
    }
  }

  // When the store names files after its products, a file with another product's code is not ours.
  const namedCount = Array.from(own).filter(isNamedAfterProduct).length;
  if (namedCount > 0) {
    for (const photo of own) {
      if (!isNamedAfterProduct(photo) && readArticleCode(photo.url)) own.delete(photo);
    }
  }
  // Scripts can list every colour. The colour on the page is the one being saved.
  const fullCode = product.codes.find((code) =>
    product.codes.some((base) => base !== code && code.startsWith(base)),
  );
  const hasFullCode = Array.from(own).some(
    (photo) => fullCode && fileNameHasCode(photo.url, [fullCode]),
  );
  if (fullCode && hasFullCode) {
    for (const photo of own) {
      if (photo.from === "script" && !fileNameHasCode(photo.url, [fullCode])) own.delete(photo);
    }
  }

  return {
    own: photos.filter((photo) => own.has(photo)),
    leftOut: photos.filter((photo) => !own.has(photo)),
  };
}

/** Size words that stores put in a folder name, such as /thumb/ring-1.jpg and /large/ring-1.jpg. */
const SMALL_COPY_FOLDER =
  /\/(?:thumbs?|thumbnails?|small|tiny|mini|medium|icon|preview|listing)\//i;
const LARGE_COPY_FOLDER = /\/(?:large|big|full|zoom|original|originals|master|xl|hires|hi-res)\//i;

/** One copy of each photo, at the largest size the page offers. */
function dropRepeatedPhotos(photos: ProductPhoto[]): ProductPhoto[] {
  const kept: Array<{ photo: ProductPhoto; stem: string; file: string | null; size: number }> = [];
  for (const photo of photos) {
    const { stem, widthHint } = canonicalImageVariantStem(photo.url);
    const fileName = stem.split("?")[0]?.split("/").pop() ?? "";
    // "1.jpg" repeats across products, so only a telling name can prove that two are the same.
    const file = fileName.length >= 8 && /\d/.test(fileName) ? fileName : null;
    const isFullSize = widthHint === FULL_SIZE_WIDTH_HINT;
    const size = SMALL_COPY_FOLDER.test(photo.url)
      ? Math.min(300, widthHint)
      : widthHint + (isFullSize && LARGE_COPY_FOLDER.test(photo.url) ? 1 : 0);
    const same = kept.find(
      (entry) => entry.stem === stem || (file !== null && entry.file === file),
    );
    if (!same) kept.push({ photo, stem, file, size });
    else if (size > same.size) {
      same.photo = { ...photo, alt: same.photo.alt || photo.alt };
      same.size = size;
    }
  }
  return kept.map(({ photo }) => photo);
}

export function extractProductDetailFromHtml(input: {
  html: string;
  productUrl: string;
}): UniversalProductDetail {
  const pageUrl = new URL(input.productUrl);
  const baseUrl = getDocumentBase(input.html, pageUrl);
  const rawSlug = productSlugFromUrl(pageUrl);
  const handle = safeAssetName(rawSlug);

  const jsonLdNodes = extractJsonLdObjects(input.html);
  const productNodes = jsonLdNodes.filter(isProductNode);
  const h1Match = input.html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const h1Text = h1Match?.[1] ? stripTags(h1Match[1]) : "";
  // A page can also describe the products it recommends.
  const productNode =
    productNodes.find((node) => {
      const url = typeof node["url"] === "string" ? resolveHttpsUrl(node["url"], baseUrl) : null;
      return url !== null && productKey(url) === productKey(input.productUrl);
    }) ??
    productNodes.find(
      (node) => typeof node["name"] === "string" && wordOverlap(h1Text, node["name"]) >= 0.75,
    ) ??
    productNodes[0];

  const titleTagMatch = input.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

  const title =
    (typeof productNode?.["name"] === "string" && decodeHtml(productNode["name"]).trim()) ||
    h1Text ||
    readMetaContents(input.html, "og:title")[0] ||
    (titleTagMatch?.[1] && decodeHtml(titleTagMatch[1]).split("|")[0]?.trim()) ||
    titleFromSlug(rawSlug);

  const description =
    (typeof productNode?.["description"] === "string" &&
      decodeHtml(productNode["description"]).trim()) ||
    readMetaContents(input.html, "description")[0] ||
    "";

  const brandObj = productNode?.["brand"] as Record<string, unknown> | string | undefined;
  const vendor =
    (typeof brandObj === "string"
      ? brandObj
      : typeof brandObj?.["name"] === "string"
        ? brandObj["name"]
        : undefined) ?? pageUrl.hostname.replace(/^www\./, "");

  const sku =
    typeof productNode?.["sku"] === "string"
      ? productNode["sku"]
      : typeof productNode?.["productGroupID"] === "string"
        ? productNode["productGroupID"]
        : undefined;

  const offersRaw = productNode?.["offers"];
  const firstOffer = Array.isArray(offersRaw)
    ? (offersRaw[0] as Record<string, unknown>)
    : (offersRaw as Record<string, unknown> | undefined);
  const priceCents = firstOffer ? parsePriceToCents(firstOffer["price"]) : null;
  const currency =
    typeof firstOffer?.["priceCurrency"] === "string" ? firstOffer["priceCurrency"] : "";
  const priceText =
    priceCents && priceCents > 0
      ? `${currency ? `${currency} ` : ""}${(priceCents / 100).toFixed(2)}`
      : undefined;

  // Every photo is first noted with the reason to believe it is this product's own, then judged.
  const codes = productFileCodes({
    pathSegments: pageUrl.pathname.split("/").map(stripPageExtension),
    ids: [
      ...["sku", "mpn", "productID", "productGroupID"]
        .map((key) => productNode?.[key])
        .filter((value): value is string => typeof value === "string"),
      ...Array.from(pageUrl.searchParams)
        .filter(([key]) => PRODUCT_ID_PARAM.test(key))
        .map(([, value]) => value),
    ],
  });
  const photos: ProductPhoto[] = [];
  const notePhoto = (
    rawCand: string,
    note: Omit<ProductPhoto, "url" | "alt" | "label">,
    altText?: string,
  ) => {
    const absolute = resolveHttpsUrl(rawCand, baseUrl);
    const resolved = absolute ? unwrapResizedImage(absolute) : null;
    if (
      !resolved ||
      VIDEO_EXT_PATTERN.test(resolved) ||
      NON_MEDIA_PATH_PATTERN.test(new URL(resolved).pathname) ||
      UI_JUNK_IMAGE_PATTERN.test(resolved)
    ) {
      return;
    }
    // Skip review avatars or blog thumbnails when clearly outside product media
    if (/\/(?:reviews|avatars|icons?)\//i.test(resolved) && !/product/i.test(resolved)) return;
    const label = altText?.trim() ?? "";
    photos.push({ url: resolved, alt: label || title, label, ...note });
  };

  // Deduplicate videos. A video that only plays inside Vimeo or YouTube is kept as a link.
  const videosByKey = new Map<string, { url: string; poster?: string; label: string }>();
  const videoLinks = new Set<string>();
  const registerVideo = (rawCand: string, poster?: string) => {
    const resolved = resolveHttpsUrl(rawCand, baseUrl);
    if (!resolved) return;
    const hasFile = VIDEO_EXT_PATTERN.test(resolved);
    if (!hasFile && /(?:vimeo|youtube|youtu)\.(?:com|be)\/|\.m3u8(?:\?|$)/i.test(resolved)) {
      videoLinks.add(resolved);
      return;
    }
    const key = canonicalUrlKey(resolved);
    if (!videosByKey.has(key)) {
      const resolvedPoster = poster ? (resolveHttpsUrl(poster, baseUrl) ?? undefined) : undefined;
      videosByKey.set(key, {
        url: resolved,
        ...(resolvedPoster ? { poster: resolvedPoster } : {}),
        label: `Product Video ${videosByKey.size + 1}`,
      });
    }
  };

  // A. Photos and videos named in the store's structured product data
  const scanSchemaNode = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) scanSchemaNode(item);
      return;
    }
    if (typeof node === "object") {
      const rec = node as Record<string, unknown>;
      const isVideo = schemaTypes(rec).includes("videoobject");
      if (!isVideo) {
        for (const image of schemaImageUrls(rec["image"])) notePhoto(image, { from: "schema" });
      }
      const contentUrl = rec["contentUrl"];
      const embedUrl = rec["embedUrl"];
      if (typeof contentUrl === "string" && VIDEO_EXT_PATTERN.test(contentUrl)) {
        registerVideo(contentUrl);
      } else if (typeof embedUrl === "string") {
        registerVideo(embedUrl);
      }
      if (Array.isArray(rec["hasVariant"])) scanSchemaNode(rec["hasVariant"]);
      if (rec["video"]) scanSchemaNode(rec["video"]);
    }
  };
  if (productNode) scanSchemaNode(productNode);
  scanSchemaNode(jsonLdNodes.filter((node) => schemaTypes(node).includes("videoobject")));

  // B. Magento keeps its gallery in a script instead of in <img> tags
  if (/mage\/gallery/i.test(input.html)) {
    for (const m of input.html.matchAll(/"full"\s*:\s*("(?:[^"\\]|\\.)+")/g)) {
      try {
        notePhoto(JSON.parse(m[1] ?? '""') as string, { from: "gallery" });
      } catch {
        // Skip an address the store wrote incorrectly.
      }
    }
  }

  // C. Photos and videos placed on the page itself
  const page = readProductPageMedia(input.html, title);
  const looseVideos: Array<{ url: string; poster?: string | undefined; order: number }> = [];
  for (const [order, tag] of page.tags.entries()) {
    // A link to a photo file is the store's own "open full size" link, so the full photo is used.
    // A photo inside a link to another page belongs to that page.
    const linked = tag.linkHref ? resolveHttpsUrl(decodeHtml(tag.linkHref), baseUrl) : null;
    const opensPhoto = linked !== null && IMAGE_EXT_PATTERN.test(linked);
    const leadsAway =
      linked !== null && !opensPhoto && productKey(linked) !== productKey(input.productUrl);
    const outside = tag.outsideProduct || leadsAway;
    const place: ProductPhoto["from"] = outside ? "elsewhere" : tag.inGallery ? "gallery" : "page";
    const note = {
      from: place,
      titleDistance: tag.titleDistance,
      sharesOnlyPage: tag.sharesOnlyPage,
      order,
    };
    const noteVideo = (raw: string, poster?: string) => {
      const resolved = resolveHttpsUrl(raw, baseUrl);
      if (!resolved) return;
      const isOwn =
        !outside && (tag.inGallery || !tag.sharesOnlyPage || fileNameHasCode(resolved, codes));
      if (isOwn) registerVideo(raw, poster);
      else if (!outside) looseVideos.push({ url: raw, poster, order });
    };

    if (tag.tag === "img") {
      const width = Number.parseInt(readAttr(tag.html, "width") ?? "", 10);
      const height = Number.parseInt(readAttr(tag.html, "height") ?? "", 10);
      if ((width > 0 && width < 48) || (height > 0 && height < 48)) continue;
      const best = opensPhoto ? linked : readBestImageUrl(tag.html, baseUrl);
      if (best) notePhoto(best, note, decodeHtml(readAttr(tag.html, "alt") ?? ""));
    } else if (tag.tag === "video") {
      const src = readAttr(tag.html, "src") ?? readAttr(tag.html, "data-src");
      if (src) noteVideo(src, readAttr(tag.html, "poster") ?? undefined);
    } else if (tag.tag === "source") {
      const type = (readAttr(tag.html, "type") ?? "").toLowerCase();
      const src = readAttr(tag.html, "src") ?? readAttr(tag.html, "data-src");
      const srcset = readAttr(tag.html, "data-srcset") ?? readAttr(tag.html, "srcset");
      if (src && (type.startsWith("video/") || VIDEO_EXT_PATTERN.test(src))) {
        noteVideo(src);
      } else if (srcset) {
        const best = pickBestSrcsetCandidate(srcset);
        if (best) notePhoto(best, note);
      }
    } else {
      // Galleries often keep their addresses in an attribute until a script needs them.
      const attrs = decodeHtml(tag.attrs).replace(/\\\//g, "/");
      for (const m of attrs.matchAll(MEDIA_ADDRESS_PATTERN)) {
        if (VIDEO_EXT_PATTERN.test(m[0])) noteVideo(m[0]);
        else if (tag.tag !== "a" || opensPhoto) notePhoto(m[0], note);
      }
      for (const m of attrs.matchAll(VIDEO_PLAYER_PATTERN)) noteVideo(m[0]);
    }
  }

  // D. Addresses inside the page's scripts count only when the file is named after this product
  for (const script of page.scripts) {
    const text = decodeHtml(script.replace(/\\u002f/gi, "/").replace(/\\\//g, "/"));
    for (const m of text.matchAll(MEDIA_ADDRESS_PATTERN)) {
      if (!VIDEO_EXT_PATTERN.test(m[0])) notePhoto(m[0], { from: "script" });
      else if (fileNameHasCode(m[0], codes)) registerVideo(m[0]);
    }
    if (textHasCode(text, codes)) {
      for (const m of text.matchAll(VIDEO_PLAYER_PATTERN)) registerVideo(m[0]);
    }
  }

  for (const url of [
    ...readMetaContents(input.html, "og:video"),
    ...readMetaContents(input.html, "og:video:secure_url"),
  ]) {
    registerVideo(url);
  }
  const { own, leftOut } = pickOwnPhotos(photos, { title, codes });
  // An unnamed video counts when it sits among the product's photos, or is the only video there is.
  const places = own.flatMap(({ order }) => (order === undefined ? [] : [order]));
  const isOnlyVideo =
    videosByKey.size === 0 &&
    videoLinks.size === 0 &&
    new Set(looseVideos.map(({ url }) => url)).size === 1;
  for (const { url, poster, order } of looseVideos) {
    if (isOnlyVideo || (order > Math.min(...places) && order < Math.max(...places))) {
      registerVideo(url, poster);
    }
  }
  if (own.length === 0) {
    for (const url of readMetaContents(input.html, "og:image")) {
      const resolved = resolveHttpsUrl(url, baseUrl);
      if (resolved) own.push({ url: resolved, alt: title, label: "", from: "schema" });
    }
  }

  // Derive breadcrumb productType when available
  const crumbNode = jsonLdNodes.find((node) => schemaTypes(node).includes("breadcrumblist"));
  let productType: string | undefined;
  if (crumbNode && Array.isArray(crumbNode["itemListElement"])) {
    const crumbs = crumbNode["itemListElement"] as Array<Record<string, unknown>>;
    if (crumbs.length >= 2) {
      const catCrumb = crumbs[crumbs.length - 2];
      if (typeof catCrumb?.["name"] === "string") productType = decodeHtml(catCrumb["name"]);
    }
  }

  const images = dropRepeatedPhotos(own).map(({ url, alt }) => ({ url, ...(alt ? { alt } : {}) }));
  const ownKeys = new Set(own.map(({ url }) => canonicalImageVariantStem(url).stem));
  const leftOutImages = dropRepeatedPhotos(leftOut)
    .map(({ url }) => url)
    .filter((url) => !ownKeys.has(canonicalImageVariantStem(url).stem))
    .slice(0, MAX_LEFT_OUT_IMAGES);

  return {
    id: productKey(input.productUrl),
    title,
    handle,
    url: input.productUrl,
    ...(productType ? { type: productType } : {}),
    vendor,
    ...(description ? { description } : {}),
    ...(sku ? { sku } : {}),
    ...(priceCents !== null ? { price: priceCents } : {}),
    ...(priceText ? { priceText } : {}),
    images,
    videos: Array.from(videosByKey.values()),
    ...(videoLinks.size > 0 ? { videoLinks: Array.from(videoLinks) } : {}),
    ...(leftOutImages.length > 0 ? { leftOutImages } : {}),
  };
}

export function getUniversalProductAssets(
  detail: UniversalProductDetail,
  cleanFilenames: boolean | { mode: "original" | "neutral" | "seo"; seoPrefix?: string } = false,
): UniversalProductAsset[] {
  const mode =
    typeof cleanFilenames === "boolean"
      ? cleanFilenames
        ? "neutral"
        : "original"
      : cleanFilenames.mode;
  const slug = safeAssetName(detail.handle);
  const seoPrefix =
    typeof cleanFilenames === "object" && cleanFilenames.seoPrefix
      ? cleanFilenames.seoPrefix
      : slug;

  const imageAssets: UniversalProductAsset[] = detail.images.map((img, index) => {
    const seq = String(index + 1).padStart(2, "0");
    const ext = extensionFor(img.url);
    const path =
      mode === "seo"
        ? `images/${seoPrefix}-${seq}.${ext}`
        : mode === "neutral"
          ? `images/image-${seq}.${ext}`
          : `images/${seq}-${slug}.${ext}`;
    return {
      url: img.url,
      path,
      label: `Image ${index + 1}`,
      kind: "image",
    };
  });

  const videoAssets: UniversalProductAsset[] = detail.videos.map((vid, index) => {
    const seq = String(index + 1).padStart(2, "0");
    const ext = extensionFor(vid.url) || "mp4";
    const path =
      mode === "seo"
        ? `videos/${seoPrefix}-${seq}.${ext}`
        : mode === "neutral"
          ? `videos/video-${seq}.${ext}`
          : `videos/${seq}-${slug}.${ext}`;
    return {
      url: vid.url,
      path,
      label: vid.label || `Video ${index + 1}`,
      kind: "video",
    };
  });

  return [...imageAssets, ...videoAssets];
}

/** An error answered by /api/non-shopify. `refused` means the store turned the app away. */
class UniversalStoreError extends Error {
  readonly refused: boolean;
  readonly canRetry: boolean;
  constructor(message: string, refused: boolean, canRetry = false) {
    super(message);
    this.name = "UniversalStoreError";
    this.refused = refused;
    this.canRetry = canRetry;
  }
}

async function readStoreError(response: Response, fallback: string): Promise<UniversalStoreError> {
  try {
    const payload = (await response.json()) as {
      error?: unknown;
      refused?: unknown;
      canRetry?: unknown;
    };
    const message =
      typeof payload.error === "string" && payload.error.trim() ? payload.error : fallback;
    return new UniversalStoreError(message, payload.refused === true, payload.canRetry === true);
  } catch {
    return new UniversalStoreError(fallback, false);
  }
}

const crawlDelayByStore = new Map<string, number>();
const nextVisitByStore = new Map<string, number>();

/** store.com and www.store.com are one store, so they share one pace. */
function storeKey(origin: string): string {
  return new URL(origin).hostname.replace(/^www\./, "");
}

/** How long to leave a store alone after it refuses a page, before asking once more. */
export const storeVisitRules = { pauseAfterRefusalMs: 15_000 };

/** Notes a page visit, so the next one leaves the pause that the store asks for. */
function markStoreVisit(origin: string): void {
  const delayMs = (crawlDelayByStore.get(storeKey(origin)) ?? 0) * 1000;
  if (delayMs === 0) return;
  nextVisitByStore.set(
    storeKey(origin),
    Math.max(nextVisitByStore.get(storeKey(origin)) ?? 0, Date.now() + delayMs),
  );
}

/** Waits for the pause that the store's robots.txt asks for between two page visits. */
async function waitForStoreTurn(
  origin: string,
  signal?: AbortSignal,
  onWait?: (seconds: number) => void,
): Promise<void> {
  const delayMs = (crawlDelayByStore.get(storeKey(origin)) ?? 0) * 1000;
  const now = Date.now();
  const turn = Math.max(now, nextVisitByStore.get(storeKey(origin)) ?? 0);
  if (delayMs > 0) nextVisitByStore.set(storeKey(origin), turn + delayMs);
  if (turn === now) return;
  onWait?.(Math.ceil((turn - now) / 1000));
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error("Export cancelled.");
      err.name = "AbortError";
      reject(err);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, turn - now);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Where each category continues, as linked by the store itself. */
const nextPageUrls = new Map<string, string>();

// Client API callers for /api/non-shopify
export async function discoverUniversalSite(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<UniversalDiscoveryPayload> {
  const trimmed = rawUrl.trim();
  const normalized = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  const response = await fetch(
    `/api/non-shopify?type=collections&url=${encodeURIComponent(normalized)}`,
    {
      headers: { Accept: "application/json" },
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    throw await readStoreError(response, `Website returned HTTP ${response.status}.`);
  }
  const discovery = (await response.json()) as UniversalDiscoveryPayload;
  crawlDelayByStore.set(storeKey(discovery.origin), discovery.crawlDelaySeconds ?? 0);
  markStoreVisit(discovery.origin);
  return discovery;
}

export async function fetchUniversalCollectionProducts(
  siteOrigin: string,
  collection: UniversalCollection,
  page: number,
  signal?: AbortSignal,
): Promise<UniversalProductsResponse> {
  const pageKeyFor = (pageNumber: number) => `${siteOrigin} ${collection.url} ${pageNumber}`;
  const nextPageUrl = nextPageUrls.get(pageKeyFor(page));
  const query = new URLSearchParams({
    type: "products",
    url: siteOrigin,
    handle: collection.handle,
    collectionUrl: collection.url,
    page: String(page),
    ...(nextPageUrl ? { pageUrl: nextPageUrl } : {}),
  });
  // "All Products" comes from the store's sitemap, so its later pages visit nothing.
  if (page > 1 && collection.handle !== ALL_PRODUCTS_HANDLE) {
    await waitForStoreTurn(siteOrigin, signal);
  } else if (page === 1) {
    markStoreVisit(siteOrigin);
  }
  const response = await fetch(`/api/non-shopify?${query.toString()}`, {
    headers: { Accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    throw await readStoreError(response, `Could not load products (HTTP ${response.status}).`);
  }
  const result = (await response.json()) as UniversalProductsResponse;
  if (result.nextPageUrl) nextPageUrls.set(pageKeyFor(page + 1), result.nextPageUrl);
  return result;
}

/** Reads one product page, at the store's own pace. A refused page is asked for once more. */
export async function fetchUniversalProductDetail(
  productUrl: string,
  signal?: AbortSignal,
  onWait?: (seconds: number, reason: "pace" | "refused") => void,
): Promise<UniversalProductDetail> {
  const recent = readRecentDetail(productUrl);
  if (recent) return recent;
  const { origin } = new URL(productUrl);
  await waitForStoreTurn(origin, signal, (seconds) => onWait?.(seconds, "pace"));
  try {
    return await requestProductDetail(productUrl, signal);
  } catch (cause) {
    if (!(cause instanceof UniversalStoreError && cause.canRetry)) throw cause;
    const again = Date.now() + storeVisitRules.pauseAfterRefusalMs;
    nextVisitByStore.set(
      storeKey(origin),
      Math.max(nextVisitByStore.get(storeKey(origin)) ?? 0, again),
    );
    await waitForStoreTurn(origin, signal, (seconds) => onWait?.(seconds, "refused"));
    return requestProductDetail(productUrl, signal);
  }
}

/** Pages read in the last minutes, so a preview followed by a download visits the store once. */
const recentDetails = new Map<string, { detail: UniversalProductDetail; readAt: number }>();
const RECENT_DETAIL_MS = 10 * 60_000;

function readRecentDetail(productUrl: string): UniversalProductDetail | null {
  const recent = recentDetails.get(productUrl);
  return recent && Date.now() - recent.readAt < RECENT_DETAIL_MS ? recent.detail : null;
}

async function requestProductDetail(
  productUrl: string,
  signal?: AbortSignal,
): Promise<UniversalProductDetail> {
  const query = new URLSearchParams({
    type: "product",
    url: productUrl,
  });
  const response = await fetch(`/api/non-shopify?${query.toString()}`, {
    headers: { Accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    throw await readStoreError(
      response,
      `Could not inspect product page (HTTP ${response.status}).`,
    );
  }
  const detail = (await response.json()) as UniversalProductDetail;
  recentDetails.set(productUrl, { detail, readAt: Date.now() });
  return detail;
}

const MAX_REFUSALS_IN_A_ROW = 3;

function listingImages(summary: UniversalProductSummary): UniversalProductDetail["images"] {
  return summary.images.map(({ src, alt }) => ({ url: src, ...(alt ? { alt } : {}) }));
}

/** What the category page alone tells about a product, for when its own page can't be read. */
function detailFromListing(summary: UniversalProductSummary): UniversalProductDetail {
  return {
    id: summary.id,
    title: summary.title,
    handle: summary.handle,
    url: summary.url,
    ...(summary.vendor ? { vendor: summary.vendor } : {}),
    ...(summary.product_type ? { type: summary.product_type } : {}),
    ...(summary.priceCents ? { price: summary.priceCents } : {}),
    images: listingImages(summary),
    videos: [],
  };
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      if (signal?.aborted) {
        const err = new Error("Export cancelled.");
        err.name = "AbortError";
        throw err;
      }
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item !== undefined) await worker(item, index);
    }
  });
  await Promise.all(workers);
}

/** Reading pages is quick on most stores, but takes most of the time where a store asks for pauses. */
function archivePercentDone(progress: ExportProgress, readsSlowly: boolean): number {
  const readingShare = readsSlowly ? 70 : 25;
  const ratio = (done: number, total: number) => (total > 0 ? Math.min(1, done / total) : 0);
  if (progress.phase === "archive") return 95 + Math.round((progress.archivePercent ?? 0) / 20);
  if (progress.phase === "media") {
    const files = (progress.filesDownloaded ?? 0) + (progress.filesSkipped ?? 0);
    return readingShare + Math.round((95 - readingShare) * ratio(files, progress.filesTotal ?? 0));
  }
  return Math.round(readingShare * ratio(progress.product, progress.productCount));
}

async function writeUniversalEntry(
  writer: ChunkedZipWriter,
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  await writer.addFile(path, bytes);
}

export async function createUniversalProductsArchive(
  siteOrigin: string,
  collection: UniversalCollection,
  products: UniversalProductSummary[],
  onProgressRaw: (progress: ExportProgress) => void,
  signal?: AbortSignal,
  cleanOptions?: Partial<ArchiveCleanOptions>,
  sharedTarget?: { writer: ChunkedZipWriter; collectionFolderOverride: string },
): Promise<{ blob: Blob; result: ExportResult }> {
  const crawlDelaySeconds = crawlDelayByStore.get(storeKey(siteOrigin)) ?? 0;
  const onProgress = (update: ExportProgress) =>
    onProgressRaw({
      ...withComputedProgress(update),
      percent: archivePercentDone(update, crawlDelaySeconds > 0),
    });
  const filenameMode = resolveFilenameMode(cleanOptions);
  const brandName = normalizeBrandName(cleanOptions?.brandName ?? "");
  const brandDomain = normalizeBrandDomain(cleanOptions?.brandDomain ?? "");
  const brandSlug = slugifySeo(brandName, 28);
  const hasCustomImagePrefix = cleanOptions?.imageNamePrefix !== undefined;
  const effectiveImagePrefix = hasCustomImagePrefix
    ? cleanOptions.imageNamePrefix
      ? slugifySeo(cleanOptions.imageNamePrefix, 32)
      : ""
    : brandSlug;

  const customFolder = cleanOptions?.customFolderName?.trim()
    ? sanitizeDownloadFolderName(cleanOptions.customFolderName, "studio-export")
    : undefined;
  const collectionFolder =
    sharedTarget?.collectionFolderOverride ??
    customFolder ??
    (filenameMode === "seo"
      ? brandSlug
      : filenameMode === "neutral"
        ? "clean-media"
        : safeAssetName(collection.handle));

  const includeSeoKit = Boolean(cleanOptions?.includeSeoKit);
  const includeAdGrowthKit = Boolean(cleanOptions?.includeAdGrowthKit);
  const stripImageMetadata = Boolean(cleanOptions?.stripImageMetadata);
  const neutralizeDate = Boolean(cleanOptions?.removeSourceFootprint);
  const imageTransform: ImageTransformOptions | undefined =
    cleanOptions?.outputFormat || cleanOptions?.maxDimension || cleanOptions?.frameMode
      ? {
          outputFormat: cleanOptions.outputFormat ?? "original",
          maxDimension: cleanOptions.maxDimension ?? 0,
          frameMode: cleanOptions.frameMode ?? "original",
        }
      : undefined;

  const uniqueProducts: UniversalProductSummary[] = [];
  const seenUrls = new Set<string>();
  for (const prod of products) {
    if (!seenUrls.has(prod.id)) {
      seenUrls.add(prod.id);
      uniqueProducts.push(prod);
    }
  }

  onProgress({
    product: 0,
    productCount: uniqueProducts.length,
    asset: 0,
    assetCount: 0,
    label: "Reading product pages…",
    phase: "details",
    filesDownloaded: 0,
    filesTotal: 0,
    filesSkipped: 0,
    bytesDownloaded: 0,
  });

  const details: Array<UniversalProductDetail | undefined> = new Array(uniqueProducts.length);
  const detailErrors: Array<string | undefined> = new Array(uniqueProducts.length);
  const failures: string[] = [];
  const recordFailure = (message: string) => {
    if (failures.length < 10) failures.push(message);
  };
  let checked = 0;
  let refusalsInARow = 0;
  let refusalMessage = "";
  const readingLabel =
    crawlDelaySeconds > 0
      ? `Reading product pages (this store asks for ${crawlDelaySeconds} seconds between pages)…`
      : "Reading product pages…";

  const reportReading = (label: string) =>
    onProgress({
      product: checked,
      productCount: uniqueProducts.length,
      asset: 0,
      assetCount: 0,
      label,
      phase: "details",
      filesDownloaded: 0,
      filesTotal: 0,
      filesSkipped: detailErrors.filter(Boolean).length,
      bytesDownloaded: 0,
    });
  reportReading(readingLabel);

  await runWithConcurrency(
    uniqueProducts,
    crawlDelaySeconds > 0 ? 1 : PRODUCT_DETAIL_CONCURRENCY,
    async (summary, idx) => {
      try {
        // A store that keeps saying no is left alone instead of being asked for every product.
        if (refusalsInARow >= MAX_REFUSALS_IN_A_ROW && !readRecentDetail(summary.url)) {
          throw new UniversalStoreError(refusalMessage, true);
        }
        const detail = await fetchUniversalProductDetail(summary.url, signal, (seconds, reason) => {
          if (reason === "refused") {
            reportReading(`The store refused a page. Trying it once more in ${seconds} seconds…`);
          }
        });
        refusalsInARow = 0;
        // The WooCommerce API gives the exact gallery, so nothing else on the page slips in.
        details[idx] =
          summary.collectionHandle.startsWith("wc:") && summary.images.length > 0
            ? { ...detail, images: listingImages(summary) }
            : detail;
      } catch (cause) {
        if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
          throw cause;
        }
        const message = cause instanceof Error ? cause.message : "Could not read product page.";
        if (cause instanceof UniversalStoreError && cause.refused) {
          refusalsInARow += 1;
          refusalMessage = message;
        }
        if (summary.images.length > 0) {
          // The category page already showed this product, so save what it showed.
          details[idx] = detailFromListing(summary);
          recordFailure(
            `${summary.title}: ${message} Saved ${summary.images.length} photo${summary.images.length === 1 ? "" : "s"} from the category page only.`,
          );
        } else {
          detailErrors[idx] = message;
        }
      } finally {
        checked += 1;
        reportReading(readingLabel);
      }
    },
    signal,
  );

  const cover = collection.image?.src;
  let filesTotal = cover ? 1 : 0;
  for (const detail of details) {
    if (detail) filesTotal += detail.images.length + detail.videos.length;
  }

  let completedFiles = 0;
  let skippedFiles = detailErrors.filter(Boolean).length;
  let cleanedImages = 0;
  let adCreativesCreated = 0;
  let bytesDownloaded = 0;
  const seoRecords: ProductSeoRecord[] = [];
  const adKitRecords: ProductAdKitRecord[] = [];
  const writer =
    sharedTarget?.writer ??
    new ChunkedZipWriter({
      baseZipName: getArchiveDownloadFilename(collection.handle, cleanOptions),
      maxPartBytes: cleanOptions?.maxPartBytes,
      neutralizeTimestamps: neutralizeDate,
      emptyComment: neutralizeDate,
      onPartReady: cleanOptions?.onPartReady,
      onArchiveProgress: (pct) => {
        onProgress({
          product: uniqueProducts.length,
          productCount: uniqueProducts.length,
          asset: pct,
          assetCount: 100,
          label: `Creating ${collectionFolder} ZIP`,
          phase: "archive",
          filesDownloaded: completedFiles,
          filesTotal,
          filesSkipped: skippedFiles,
          bytesDownloaded,
          archivePercent: pct,
        });
      },
    });
  const usedFolderNames = new Set<string>();
  const reserveSlug = (base: string): string => {
    let candidate = base || "item";
    let suffix = 2;
    while (usedFolderNames.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    usedFolderNames.add(candidate);
    return candidate;
  };
  const padWidth = Math.max(2, String(uniqueProducts.length).length);

  for (let i = 0; i < uniqueProducts.length; i += 1) {
    const summary = uniqueProducts[i];
    const detail = details[i];
    if (!summary) continue;
    if (!detail) {
      recordFailure(`${summary.title}: ${detailErrors[i] ?? "Could not inspect product page."}`);
      continue;
    }

    const cleanSeoTitle = stripSourceBrandText(detail.title, detail.vendor ?? null, siteOrigin);
    const seoBaseHandle = slugifySeo(cleanSeoTitle, 52);
    let seoHandle = seoBaseHandle;
    let folderRel: string;

    if (filenameMode === "seo") {
      seoHandle = reserveSlug(seoBaseHandle);
      folderRel = seoHandle;
    } else if (filenameMode === "neutral") {
      folderRel = `item-${String(i + 1).padStart(padWidth, "0")}`;
    } else {
      folderRel = `products/${reserveSlug(safeAssetName(summary.handle))}`;
    }

    const productFolder = `${collectionFolder}/${folderRel}`;
    const seoFilePrefix = effectiveImagePrefix
      ? slugifySeo(`${effectiveImagePrefix}-${seoHandle}`, 60)
      : slugifySeo(seoHandle, 60);
    const brandOwnership: CleanBrandOwnership | undefined = cleanOptions?.injectBrandOwnership
      ? {
          title: cleanSeoTitle,
          description: `${cleanSeoTitle} crafted by ${brandName}`,
          brandName,
          copyright: `© ${new Date().getFullYear()} ${brandName}`,
          url: `https://${brandDomain}/products/${seoHandle}`,
        }
      : undefined;

    const assets = getUniversalProductAssets(detail, {
      mode: filenameMode,
      seoPrefix: seoFilePrefix,
    });
    const recordedMedia: Array<{
      path: string;
      url: string;
      label: string;
      kind: "image" | "video";
      downloaded: boolean;
    }> = new Array(assets.length);
    let primaryImageSample: { bytes: Uint8Array; contentType: string } | null = null;

    await runWithConcurrency(
      assets,
      ASSET_DOWNLOAD_CONCURRENCY,
      async (asset, assetIdx) => {
        try {
          const { bytes, contentType } = await fetchMediaBytes(asset.url, signal, (chunk) => {
            bytesDownloaded += chunk;
          });
          let finalBytes: Uint8Array = bytes;
          let finalContentType = contentType;
          const hasTransform =
            imageTransform &&
            ((imageTransform.outputFormat && imageTransform.outputFormat !== "original") ||
              (imageTransform.maxDimension && imageTransform.maxDimension > 0) ||
              (imageTransform.frameMode && imageTransform.frameMode !== "original"));

          if (asset.kind === "image" && (stripImageMetadata || hasTransform)) {
            const sanitized = await sanitizeImageBytes(bytes, contentType, imageTransform);
            finalBytes = brandOwnership
              ? injectCleanBrandOwnership(sanitized.bytes, sanitized.mimeType, brandOwnership)
              : sanitized.bytes;
            finalContentType = sanitized.mimeType;
            cleanedImages += 1;
          } else if (asset.kind === "video" && stripImageMetadata) {
            finalBytes = stripVideoContainerMetadata(bytes, contentType);
            cleanedImages += 1;
          }

          const extension = extensionFor(asset.url, finalContentType);
          const relPath = replacePathExtension(
            asset.path,
            asset.kind === "video" && !VIDEO_EXT_PATTERN.test(`.${extension}`) ? "mp4" : extension,
          );
          await writeUniversalEntry(writer, `${productFolder}/${relPath}`, finalBytes);
          completedFiles += 1;
          recordedMedia[assetIdx] = {
            path: relPath,
            url: asset.url,
            label: asset.label,
            kind: asset.kind,
            downloaded: true,
          };
          if (asset.kind === "image" && (assetIdx === 0 || primaryImageSample === null)) {
            primaryImageSample = { bytes: finalBytes, contentType: finalContentType };
          }
        } catch (cause) {
          if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
            throw cause;
          }
          skippedFiles += 1;
          recordedMedia[assetIdx] = {
            path: asset.path,
            url: asset.url,
            label: asset.label,
            kind: asset.kind,
            downloaded: false,
          };
          recordFailure(
            `${summary.title} (${asset.label}): ${cause instanceof Error ? cause.message : "Download failed."}`,
          );
        }
        onProgress({
          product: i + 1,
          productCount: uniqueProducts.length,
          asset: assetIdx + 1,
          assetCount: assets.length,
          label: `Downloading ${summary.title}`,
          phase: "media",
          filesDownloaded: completedFiles,
          filesTotal,
          filesSkipped: skippedFiles,
          bytesDownloaded,
        });
      },
      signal,
    );

    // Files finish in any order, so read the paths back in gallery order.
    const downloadedImagePaths = recordedMedia
      .filter((item) => item?.downloaded && item.kind === "image")
      .map((item) => item.path);

    const videoLinks = detail.videoLinks ?? [];
    if (videoLinks.length > 0) {
      await writeUniversalEntry(
        writer,
        `${productFolder}/videos/video-links.txt`,
        `These videos only play on their own website, so there is no file to save.\n\n${videoLinks.join("\n")}\n`,
      );
      skippedFiles += videoLinks.length;
      recordFailure(
        `${summary.title}: ${videoLinks.length} video${videoLinks.length === 1 ? " plays" : "s play"} only on another website, so the link is saved in videos/video-links.txt.`,
      );
    }
    if (assets.length === 0 && videoLinks.length === 0) {
      skippedFiles += 1;
      recordFailure(`${summary.title}: no downloadable images or videos were found.`);
    }

    if (includeSeoKit) {
      seoRecords.push(
        buildProductSeoRecord({
          rawTitle: detail.title,
          rawProductType: detail.type ?? summary.product_type ?? null,
          sourceVendor: detail.vendor ?? null,
          storeOrigin: siteOrigin,
          priceCents: detail.price ?? null,
          folder: folderRel,
          seoHandle,
          imagePaths: downloadedImagePaths,
          brand: { brandName, brandDomain },
        }),
      );
    }

    if (includeAdGrowthKit) {
      const attributes = detectJewelryAttributes(
        cleanSeoTitle,
        detail.type ?? null,
        detail.description,
      );
      const creativeSubline = formatCreativeSubline(attributes);
      let metaFeedRel = "";
      let pinterestRel = "";
      let storyRel = "";
      if (primaryImageSample !== null) {
        const sample = primaryImageSample as { bytes: Uint8Array; contentType: string };
        const baseName = filenameMode === "neutral" ? "creative" : seoFilePrefix;
        const feedCard = await renderLuxuryAdCreative(sample.bytes, sample.contentType, {
          variant: "meta-feed-4x5",
          brandName,
          brandDomain,
          productTitle: cleanSeoTitle,
          subline: creativeSubline,
          outputFormat: imageTransform?.outputFormat,
        });
        if (feedCard) {
          const rel = `ad-creatives/${baseName}-meta-feed-4x5.${extensionFor("", feedCard.mimeType)}`;
          await writeUniversalEntry(writer, `${productFolder}/${rel}`, feedCard.bytes);
          metaFeedRel = `${folderRel}/${rel}`;
          adCreativesCreated += 1;
        }
        const pinCard = await renderLuxuryAdCreative(sample.bytes, sample.contentType, {
          variant: "pinterest-2x3",
          brandName,
          brandDomain,
          productTitle: cleanSeoTitle,
          subline: creativeSubline,
          outputFormat: imageTransform?.outputFormat,
        });
        if (pinCard) {
          const rel = `ad-creatives/${baseName}-pinterest-2x3.${extensionFor("", pinCard.mimeType)}`;
          await writeUniversalEntry(writer, `${productFolder}/${rel}`, pinCard.bytes);
          pinterestRel = `${folderRel}/${rel}`;
          adCreativesCreated += 1;
        }
        const storyCard = await renderLuxuryAdCreative(sample.bytes, sample.contentType, {
          variant: "story-whatsapp-9x16",
          brandName,
          brandDomain,
          productTitle: cleanSeoTitle,
          subline: creativeSubline,
          outputFormat: imageTransform?.outputFormat,
        });
        if (storyCard) {
          const rel = `ad-creatives/${baseName}-story-9x16.${extensionFor("", storyCard.mimeType)}`;
          await writeUniversalEntry(writer, `${productFolder}/${rel}`, storyCard.bytes);
          storyRel = `${folderRel}/${rel}`;
          adCreativesCreated += 1;
        }
      }
      const primaryCleanImage = downloadedImagePaths[0]
        ? `${folderRel}/${downloadedImagePaths[0]}`
        : "";
      adKitRecords.push(
        buildProductAdKitRecord({
          rawTitle: detail.title,
          rawProductType: detail.type ?? null,
          rawDescription: detail.description ?? null,
          sourceVendor: detail.vendor ?? null,
          storeOrigin: siteOrigin,
          folder: folderRel,
          seoHandle,
          primaryImageFile: primaryCleanImage,
          metaFeedCreative: metaFeedRel || primaryCleanImage,
          storyCreative: storyRel || primaryCleanImage,
          pinterestCreative: pinterestRel || metaFeedRel || primaryCleanImage,
          brand: { brandName, brandDomain },
        }),
      );
    }

    if (!neutralizeDate && completedFiles > 0) {
      await writeUniversalEntry(
        writer,
        `${productFolder}/product.json`,
        JSON.stringify(
          {
            id: detail.id,
            title: detail.title,
            handle: detail.handle,
            vendor: detail.vendor ?? null,
            productType: detail.type ?? summary.product_type ?? null,
            description: detail.description ?? "",
            sku: detail.sku ?? null,
            priceCents: detail.price ?? null,
            source: detail.url,
            media: recordedMedia.filter(Boolean),
            ...(videoLinks.length > 0 ? { videoLinks } : {}),
          },
          null,
          2,
        ),
      );
    }
  }

  let coverFile: string | null = null;
  if (cover) {
    try {
      const { bytes, contentType } = await fetchMediaBytes(cover, signal, (chunk) => {
        bytesDownloaded += chunk;
      });
      const prepared =
        stripImageMetadata || imageTransform
          ? await sanitizeImageBytes(bytes, contentType, imageTransform)
          : { bytes, mimeType: contentType };
      if (stripImageMetadata) cleanedImages += 1;
      const baseName =
        filenameMode === "seo"
          ? `${brandSlug}-collection-cover`
          : filenameMode === "neutral"
            ? "cover"
            : "collection-cover";
      coverFile = `${baseName}.${extensionFor(cover, prepared.mimeType)}`;
      await writeUniversalEntry(writer, `${collectionFolder}/${coverFile}`, prepared.bytes);
      completedFiles += 1;
    } catch (cause) {
      if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) throw cause;
      skippedFiles += 1;
      recordFailure(
        `Collection cover: ${cause instanceof Error ? cause.message : "Download failed."}`,
      );
    }
  }

  if (includeSeoKit && seoRecords.length > 0) {
    const brandCfg = { brandName, brandDomain };
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/seo-kit/seo-import.csv`,
      buildSeoKitCsv(seoRecords),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/seo-kit/image-sitemap.xml`,
      buildImageSitemapXml(seoRecords, brandCfg),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/seo-kit/google-merchant-feed.tsv`,
      buildGoogleMerchantFeedTsv(seoRecords, brandCfg),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/seo-kit/indexnow-payload.json`,
      buildIndexNowPayload(seoRecords, brandCfg),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/seo-kit/shopify-head-snippets.html`,
      seoRecords
        .map((rec) => `<!-- ${rec.title} -->\n${buildShopifyHeadSnippet(rec, brandCfg)}`)
        .join("\n\n"),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/seo-kit/product-schemas.json`,
      JSON.stringify(
        seoRecords.map((rec) => ({
          folder: rec.folder,
          handle: rec.handle,
          title: rec.title,
          metaTitle: rec.metaTitle,
          metaDescription: rec.metaDescription,
          targetUrl: rec.targetUrl,
          images: rec.images,
          jsonLd: rec.jsonLd,
        })),
        null,
        2,
      ),
    );
  }

  if (includeAdGrowthKit && adKitRecords.length > 0) {
    const brandCfg = { brandName, brandDomain };
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/ad-growth-kit/START-HERE-AD-PLAYBOOK.md`,
      buildAdLaunchPlaybook(brandCfg, adKitRecords.length),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/ad-growth-kit/meta-instagram-ads.csv`,
      buildMetaAdsCsv(adKitRecords),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/ad-growth-kit/viral-reels-pinterest-kit.csv`,
      buildViralSocialCsv(adKitRecords),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/ad-growth-kit/google-ads-keywords.csv`,
      buildGoogleAdsCsv(adKitRecords),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/ad-growth-kit/google-ads-negative-keywords.txt`,
      buildNegativeKeywordsText(),
    );
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/ad-growth-kit/whatsapp-vip-concierge-scripts.txt`,
      buildWhatsappConciergeScripts(brandCfg),
    );
  }

  if (!neutralizeDate && completedFiles > 0) {
    await writeUniversalEntry(
      writer,
      `${collectionFolder}/manifest.json`,
      JSON.stringify(
        {
          collection: { title: collection.title, handle: collection.handle },
          store: siteOrigin,
          coverFile,
          exportedAt: new Date().toISOString(),
          products: uniqueProducts.map(({ title, handle }) => ({ title, handle })),
          filesDownloaded: completedFiles,
          filesSkipped: skippedFiles,
        },
        null,
        2,
      ),
    );
  }

  let finalBlob = new Blob([]);
  let finalParts: ChunkedZipPart[] | undefined;
  let finalPartCount: number | undefined;
  if (!sharedTarget) {
    onProgress({
      product: uniqueProducts.length,
      productCount: uniqueProducts.length,
      asset: 0,
      assetCount: 100,
      label: `Creating ${collectionFolder}.zip`,
      phase: "archive",
      filesDownloaded: completedFiles,
      filesTotal,
      filesSkipped: skippedFiles,
      bytesDownloaded,
      archivePercent: 0,
    });
    const finalized = await writer.finalize();
    finalBlob = finalized.firstBlob;
    finalParts = finalized.parts;
    finalPartCount = finalized.partCount;
  }

  const multiPartMeta =
    finalParts && finalPartCount !== undefined && finalPartCount > 1
      ? { parts: finalParts, partCount: finalPartCount }
      : {};

  return {
    blob: finalBlob,
    result: {
      files: completedFiles,
      skipped: skippedFiles,
      products: uniqueProducts.length,
      ...(failures.length > 0 ? { failures } : {}),
      ...(stripImageMetadata ? { cleanedImages } : {}),
      ...(includeSeoKit ? { seoKitIncluded: seoRecords.length > 0 } : {}),
      ...(includeAdGrowthKit ? { adKitIncluded: adKitRecords.length > 0, adCreativesCreated } : {}),
      ...multiPartMeta,
    },
  };
}

export async function createUniversalCollectionsArchive(
  siteOrigin: string,
  selections: UniversalCollectionProductSelection[],
  onProgressRaw: (progress: ExportProgress) => void,
  signal?: AbortSignal,
  cleanOptions?: Partial<ArchiveCleanOptions>,
): Promise<{ blob: Blob; result: ExportResult }> {
  const validSelections = selections.filter((s) => s.products.length > 0);
  if (validSelections.length === 0) {
    throw new Error("Choose at least one product to download.");
  }
  if (validSelections.length === 1 && validSelections[0]) {
    return createUniversalProductsArchive(
      siteOrigin,
      validSelections[0].collection,
      validSelections[0].products,
      onProgressRaw,
      signal,
      cleanOptions,
    );
  }

  const customRoot = cleanOptions?.customFolderName?.trim()
    ? sanitizeDownloadFolderName(cleanOptions.customFolderName, "studio-export")
    : null;
  const totalProducts = validSelections.reduce((sum, s) => sum + s.products.length, 0);
  const padWidth = String(validSelections.length).length;

  let doneProducts = 0;
  let doneFiles = 0;
  let skippedFiles = 0;
  let bytesDownloaded = 0;
  let cleanedImages = 0;
  let seoKitIncluded = false;
  let adKitIncluded = false;
  let adCreativesCreated = 0;
  const failures: string[] = [];

  let highestPercent = 0;

  const combinedWriter = new ChunkedZipWriter({
    baseZipName: getArchiveDownloadFilename("non-shopify-collections", cleanOptions),
    maxPartBytes: cleanOptions?.maxPartBytes,
    neutralizeTimestamps: cleanOptions?.removeSourceFootprint,
    emptyComment: cleanOptions?.removeSourceFootprint,
    onPartReady: cleanOptions?.onPartReady,
    onArchiveProgress: (pct) => {
      const nextPercent = Math.max(highestPercent, Math.min(100, 95 + Math.round(pct / 20)));
      highestPercent = nextPercent;
      onProgressRaw({
        ...withComputedProgress({
          product: totalProducts,
          productCount: totalProducts,
          asset: pct,
          assetCount: 100,
          label: "Combining category folders",
          phase: "archive",
          filesDownloaded: doneFiles,
          filesSkipped: skippedFiles,
          bytesDownloaded,
          archivePercent: pct,
        }),
        percent: nextPercent,
      });
    },
  });

  for (const [idx, selection] of validSelections.entries()) {
    const colSubfolder = cleanOptions?.removeSourceFootprint
      ? `collection-${String(idx + 1).padStart(padWidth, "0")}`
      : safeAssetName(selection.collection.handle);
    const targetPrefix = customRoot ? `${customRoot}/${colSubfolder}` : colSubfolder;

    let localBytes = 0;
    const { result } = await createUniversalProductsArchive(
      siteOrigin,
      selection.collection,
      selection.products,
      (u) => {
        localBytes = Math.max(localBytes, u.bytesDownloaded ?? 0);
        const update: ExportProgress = {
          product: Math.min(totalProducts, doneProducts + u.product),
          productCount: totalProducts,
          asset: u.asset,
          assetCount: u.assetCount,
          label: `${selection.collection.title} · ${u.label}`,
          ...(u.phase ? { phase: u.phase } : {}),
          filesDownloaded: doneFiles + (u.filesDownloaded ?? 0),
          ...(u.filesTotal ? { filesTotal: doneFiles + skippedFiles + u.filesTotal } : {}),
          filesSkipped: skippedFiles + (u.filesSkipped ?? 0),
          bytesDownloaded: bytesDownloaded + localBytes,
        };
        const productsDone = doneProducts + ((u.percent ?? 0) / 100) * selection.products.length;
        const nextPercent = Math.max(
          highestPercent,
          Math.min(95, Math.round((productsDone / totalProducts) * 95)),
        );
        highestPercent = nextPercent;
        onProgressRaw({
          ...withComputedProgress(update),
          percent: nextPercent,
        });
      },
      signal,
      cleanOptions,
      { writer: combinedWriter, collectionFolderOverride: targetPrefix },
    );
    bytesDownloaded += localBytes;

    doneProducts += result.products;
    doneFiles += result.files;
    skippedFiles += result.skipped;
    cleanedImages += result.cleanedImages ?? 0;
    seoKitIncluded ||= Boolean(result.seoKitIncluded);
    adKitIncluded ||= Boolean(result.adKitIncluded);
    adCreativesCreated += result.adCreativesCreated ?? 0;
    for (const f of result.failures ?? []) {
      if (failures.length < 10) failures.push(f);
    }
  }

  const finalized = await combinedWriter.finalize();

  return {
    blob: finalized.firstBlob,
    result: {
      files: doneFiles,
      skipped: skippedFiles,
      products: doneProducts,
      parts: finalized.parts,
      partCount: finalized.partCount,
      ...(failures.length > 0 ? { failures } : {}),
      ...(cleanOptions?.stripImageMetadata ? { cleanedImages } : {}),
      ...(seoKitIncluded ? { seoKitIncluded } : {}),
      ...(adKitIncluded ? { adKitIncluded, adCreativesCreated } : {}),
    },
  };
}
