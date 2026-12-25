import type JSZip from "jszip";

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
  createCurrentZipDate,
  extensionFor,
  fetchMediaBytes,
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
};

export type UniversalDiscoveryPayload = {
  engine: "woocommerce" | "sitemap+html" | "html";
  origin: string;
  siteTitle: string;
  collections: UniversalCollection[];
  initialCollectionHandle?: string | undefined;
  initialProductUrl?: string | undefined;
  directProducts?: UniversalProductSummary[] | undefined;
};

export type UniversalProductsResponse = {
  products: UniversalProductSummary[];
  hasMore: boolean;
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
  "customer",
  "delivery",
  "editorial",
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
  "catalog",
  "c",
  "cat",
  "p",
  "product",
  "products",
  "item",
  "items",
  "dp",
]);

const VIDEO_EXT_PATTERN = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)(?:[?#]|$)/i;
const IMAGE_EXT_PATTERN = /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp|tiff?)(?:[?#]|$)/i;
const NON_MEDIA_PATH_PATTERN =
  /\.(?:svg|ico|css|js|mjs|woff2?|ttf|eot|json|xml|pdf|txt|zip|mp3|wav)$/i;
const UI_JUNK_IMAGE_PATTERN =
  /(?:^|\/|_|-)(?:logo|favicon|sprite|placeholder|spinner|loader|pixel|spacer|1x1|arrow|chevron|whatsapp|instagram|facebook|twitter|pinterest|tiktok|youtube)(?:[-_./]|$)/i;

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

function stripTags(htmlFragment: string): string {
  return decodeHtml(htmlFragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function readAttr(tag: string, attrName: string): string | null {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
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
    if (resolved.protocol !== "https:") return null;
    resolved.hash = "";
    return resolved.toString();
  } catch {
    return null;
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

function pickBestSrcsetCandidate(srcset: string): string | null {
  const entries = srcset
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const pieces = part.split(/\s+/);
      const url = pieces[0] ?? "";
      const desc = pieces[1] ?? "";
      const wMatch = desc.match(/^(\d+)w$/i);
      const xMatch = desc.match(/^(\d+(?:\.\d+)?)x$/i);
      const score = wMatch?.[1]
        ? Number.parseInt(wMatch[1], 10)
        : xMatch?.[1]
          ? Math.round(Number.parseFloat(xMatch[1]) * 1000)
          : 1;
      return { url, score };
    })
    .filter((item) => Boolean(item.url));
  if (entries.length === 0) return null;
  entries.sort((a, b) => b.score - a.score);
  return entries[0]?.url ?? null;
}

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
      .replace(/_(?:pico|icon|thumb|small|compact|medium|large|grande|master)$/i, "");
    return {
      stem: `${u.origin}${stemPath}`.toLowerCase(),
      widthHint: widthHint || 1000,
    };
  } catch {
    return { stem: rawUrl.toLowerCase(), widthHint: 0 };
  }
}

function extractJsonLdObjects(html: string): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const regex = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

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
    }
  };

  for (const match of html.matchAll(regex)) {
    const body = match[1]?.trim();
    if (!body) continue;
    try {
      visit(JSON.parse(body) as unknown);
    } catch {
      // Skip malformed JSON-LD script blocks on external websites.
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
} {
  const sitemapIndexUrls: string[] = [];
  const pageUrls: string[] = [];

  for (const block of xml.matchAll(/<sitemap\b[^>]*>[\s\S]*?<\/sitemap>/gi)) {
    const loc = block[0].match(/<loc[^>]*>([\s\S]*?)<\/loc>/i)?.[1];
    if (loc) sitemapIndexUrls.push(decodeHtml(loc).trim());
  }
  for (const block of xml.matchAll(/<url\b[^>]*>[\s\S]*?<\/url>/gi)) {
    const loc = block[0].match(/<loc[^>]*>([\s\S]*?)<\/loc>/i)?.[1];
    if (loc) pageUrls.push(decodeHtml(loc).trim());
  }
  if (sitemapIndexUrls.length === 0 && pageUrls.length === 0) {
    for (const m of xml.matchAll(/<loc[^>]*>([\s\S]*?)<\/loc>/gi)) {
      const loc = decodeHtml(m[1] ?? "").trim();
      if (!loc) continue;
      if (/\.xml(?:[?#]|$)/i.test(loc)) sitemapIndexUrls.push(loc);
      else pageUrls.push(loc);
    }
  }
  return { sitemapIndexUrls, pageUrls };
}

function classifyPathCategory(pathname: string): {
  categorySlug: string;
  categoryTitle: string;
  isLikelyProduct: boolean;
  productSlug?: string;
} | null {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;

  const first = (segments[0] ?? "").toLowerCase();
  if (NON_CATALOG_SEGMENTS.has(first) || NON_MEDIA_PATH_PATTERN.test(pathname)) return null;

  // e.g. /collections/rings/products/oval OR /category/rings/item
  if (GENERIC_CATEGORY_ROOTS.has(first)) {
    if (segments.length === 1) return null;
    if (
      first === "product" ||
      first === "products" ||
      first === "item" ||
      first === "items" ||
      first === "p" ||
      first === "dp"
    ) {
      const tailSlug = segments[segments.length - 1];
      return {
        categorySlug: "all-products",
        categoryTitle: "All Products",
        isLikelyProduct: true,
        ...(tailSlug ? { productSlug: tailSlug } : {}),
      };
    }
    const categorySlug = safeAssetName(segments[1] ?? "catalog");
    if (NON_CATALOG_SEGMENTS.has(categorySlug)) return null;
    const tailSlug = segments[segments.length - 1];
    return {
      categorySlug,
      categoryTitle: titleFromSlug(segments[1] ?? categorySlug),
      isLikelyProduct: segments.length >= 3 && !/^page$/i.test(segments[2] ?? ""),
      ...(segments.length >= 3 && tailSlug ? { productSlug: tailSlug } : {}),
    };
  }

  // e.g. /rings/ or /rings/quill-emerald-cut-solitaire-vr260001/
  const second = (segments[1] ?? "").toLowerCase();
  if (segments.length >= 2 && second === "page") {
    return {
      categorySlug: safeAssetName(first),
      categoryTitle: titleFromSlug(first),
      isLikelyProduct: false,
    };
  }
  const tailSlug = segments[segments.length - 1];
  return {
    categorySlug: safeAssetName(first),
    categoryTitle: titleFromSlug(first),
    isLikelyProduct: segments.length >= 2,
    ...(segments.length >= 2 && tailSlug ? { productSlug: tailSlug } : {}),
  };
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
  wpCategories?: WpStoreCategoryInput[];
}): {
  engine: "woocommerce" | "sitemap+html" | "html";
  siteTitle: string;
  collections: UniversalCollection[];
  initialCollectionHandle?: string;
  initialProductUrl?: string;
} {
  const baseUrl = new URL(input.targetUrl);
  const originUrl = new URL(input.origin);
  const titleMatch = input.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const siteTitle =
    (titleMatch?.[1] ? decodeHtml(titleMatch[1]).replace(/\s+/g, " ").trim() : "") ||
    originUrl.hostname.replace(/^www\./, "");

  // 1. WooCommerce Store API categories take priority when available
  if (input.wpCategories && input.wpCategories.length > 0) {
    const wcCollections: UniversalCollection[] = input.wpCategories
      .filter((cat) => (cat.count ?? 0) > 0)
      .map((cat) => ({
        id: `wc:${cat.id}`,
        title: decodeHtml(cat.name),
        handle: `wc:${cat.id}`,
        url: `${input.origin}/product-category/${encodeURIComponent(cat.slug)}/`,
        products_count: cat.count ?? 0,
        image: cat.image?.src ? { src: cat.image.src, alt: cat.image.alt ?? cat.name } : null,
        source: "woocommerce",
      }));
    if (wcCollections.length > 0) {
      const targetMatch = wcCollections.find(
        (col) =>
          baseUrl.pathname.toLowerCase().includes(`/${col.handle.replace(/^wc:/, "")}`) ||
          baseUrl.pathname.toLowerCase().includes(safeAssetName(col.title)),
      );
      const initialHandle = targetMatch?.handle ?? wcCollections[0]?.handle;
      return {
        engine: "woocommerce",
        siteTitle,
        collections: wcCollections,
        ...(initialHandle ? { initialCollectionHandle: initialHandle } : {}),
      };
    }
  }

  // 2. Analyze JSON-LD on the target page (detect if user pasted a Product page or Collection page directly)
  const jsonLdNodes = extractJsonLdObjects(input.html);
  const hasProductSchemaOnTarget = jsonLdNodes.some((node) => {
    const t = String(node["@type"] ?? "").toLowerCase();
    return t === "product" || t === "productgroup";
  });

  // 3. Collect category groups from XML sitemaps + target page anchors
  const groupedUrls = new Map<
    string,
    {
      handle: string;
      title: string;
      url: string;
      productUrls: Set<string>;
      image: string | null;
      source: UniversalCollection["source"];
    }
  >();

  const ensureGroup = (
    handle: string,
    title: string,
    url: string,
    source: UniversalCollection["source"],
  ) => {
    const existing = groupedUrls.get(handle);
    if (!existing) {
      groupedUrls.set(handle, {
        handle,
        title,
        url,
        productUrls: new Set(),
        image: null,
        source,
      });
    } else if (!existing.url && url) {
      existing.url = url;
    }
    return groupedUrls.get(handle)!;
  };

  for (const rawUrl of input.sitemapUrls) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl, originUrl);
    } catch {
      continue;
    }
    if (parsed.origin !== originUrl.origin) continue;
    const classified = classifyPathCategory(parsed.pathname);
    if (!classified) continue;

    const colPath =
      classified.categorySlug === "all-products"
        ? input.origin
        : `${input.origin}/${classified.categorySlug}/`;
    const group = ensureGroup(
      classified.categorySlug,
      classified.categoryTitle,
      colPath,
      "sitemap",
    );
    if (classified.isLikelyProduct) {
      group.productUrls.add(parsed.toString());
    }
  }

  // Discover category links and images from HTML navigation / category tiles
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of input.html.matchAll(anchorRegex)) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const rawHref = hrefMatch?.[1] ?? hrefMatch?.[2];
    if (!rawHref) continue;

    const resolved = resolveHttpsUrl(rawHref, baseUrl);
    if (!resolved) continue;
    const parsed = new URL(resolved);
    if (parsed.origin !== originUrl.origin || parsed.search) continue;

    const classified = classifyPathCategory(parsed.pathname);
    if (!classified) continue;

    const anchorImgMatch = inner.match(/<img\b[^>]*>/i);
    let anchorImage: string | null = null;
    if (anchorImgMatch?.[0]) {
      const imgTag = anchorImgMatch[0];
      const cand =
        pickBestSrcsetCandidate(readAttr(imgTag, "srcset") ?? "") ??
        readAttr(imgTag, "data-src") ??
        readAttr(imgTag, "src");
      if (cand) {
        const resolvedImg = resolveHttpsUrl(cand, baseUrl);
        if (resolvedImg && !UI_JUNK_IMAGE_PATTERN.test(resolvedImg)) {
          anchorImage = resolvedImg;
        }
      }
    }

    const segments = parsed.pathname.split("/").filter(Boolean);
    const isCategoryLanding =
      !classified.isLikelyProduct ||
      (segments.length === 2 && GENERIC_CATEGORY_ROOTS.has((segments[0] ?? "").toLowerCase()));

    if (isCategoryLanding) {
      const linkText = stripTags(inner);
      const cleanTitle =
        linkText && linkText.length >= 2 && linkText.length <= 42
          ? linkText
          : classified.categoryTitle;
      const group = ensureGroup(
        classified.categorySlug,
        cleanTitle,
        parsed.toString(),
        "navigation",
      );
      if (!group.image && anchorImage) group.image = anchorImage;
      // Upgrade title if navigation gave a nicer label than slug
      if (linkText && linkText.length >= 2 && linkText.length <= 36) {
        group.title = linkText;
      }
    } else {
      const colUrl = `${input.origin}/${classified.categorySlug}/`;
      const group = ensureGroup(
        classified.categorySlug,
        classified.categoryTitle,
        colUrl,
        input.sitemapUrls.length > 0 ? "sitemap" : "navigation",
      );
      group.productUrls.add(parsed.toString());
      if (!group.image && anchorImage) group.image = anchorImage;
    }
  }

  let collections: UniversalCollection[] = Array.from(groupedUrls.values())
    .filter((entry) => entry.productUrls.size > 0 || entry.source === "navigation")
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
  const targetPathname = baseUrl.pathname.replace(/\/+$/, "") || "/";
  let initialCollectionHandle: string | undefined;

  if (targetPathname !== "/" && !hasProductSchemaOnTarget) {
    const targetInfo = classifyPathCategory(baseUrl.pathname);
    const matched = targetInfo
      ? collections.find(
          (c) =>
            c.handle === targetInfo.categorySlug ||
            canonicalUrlKey(c.url) === canonicalUrlKey(input.targetUrl),
        )
      : collections.find((c) => canonicalUrlKey(c.url) === canonicalUrlKey(input.targetUrl));
    if (matched) {
      initialCollectionHandle = matched.handle;
    } else {
      const customHandle = safeAssetName(
        baseUrl.pathname.split("/").filter(Boolean).join("-") || "selected-collection",
      );
      const customCol: UniversalCollection = {
        id: customHandle,
        title: titleFromSlug(baseUrl.pathname.split("/").filter(Boolean).pop() ?? siteTitle),
        handle: customHandle,
        url: input.targetUrl,
        products_count: 0,
        image: null,
        source: "page",
      };
      collections = [customCol, ...collections];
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
    if (hasProductSchemaOnTarget) {
      const prodClass = classifyPathCategory(baseUrl.pathname);
      initialCollectionHandle =
        collections.find((c) => c.handle === prodClass?.categorySlug)?.handle ??
        collections[0]?.handle;
    } else {
      initialCollectionHandle = collections[0]?.handle;
    }
  }

  return {
    engine: input.sitemapUrls.length > 0 ? "sitemap+html" : "html",
    siteTitle,
    collections,
    ...(initialCollectionHandle ? { initialCollectionHandle } : {}),
    ...(hasProductSchemaOnTarget ? { initialProductUrl: input.targetUrl } : {}),
  };
}

export function extractCollectionProductsFromHtml(input: {
  html: string;
  pageUrl: string;
  collectionHandle: string;
  sitemapUrls?: string[];
  page?: number;
  pageSize?: number;
}): {
  products: UniversalProductSummary[];
  hasMore: boolean;
  nextPageUrl?: string;
} {
  const baseUrl = new URL(input.pageUrl);
  const page = Math.max(1, input.page ?? 1);
  const pageSize = input.pageSize ?? UNIVERSAL_PAGE_SIZE;

  const byUrl = new Map<string, UniversalProductSummary>();

  const upsertProduct = (candidate: {
    url: string;
    title: string;
    imageSrc?: string | null;
    priceText?: string;
    priceCents?: number | null;
    vendor?: string;
    productType?: string;
  }) => {
    const key = canonicalUrlKey(candidate.url);
    const parsed = new URL(candidate.url);
    const segs = parsed.pathname.split("/").filter(Boolean);
    const rawSlug = segs[segs.length - 1] ?? "item";
    if (!rawSlug || /^page$/i.test(segs[segs.length - 2] ?? "")) return;
    if (NON_CATALOG_SEGMENTS.has(rawSlug.toLowerCase())) return;
    if (key === canonicalUrlKey(input.pageUrl)) return;

    const existing = byUrl.get(key);
    const cleanTitle = candidate.title.trim() || titleFromSlug(rawSlug);
    const imageEntry = candidate.imageSrc ? [{ src: candidate.imageSrc, alt: cleanTitle }] : [];

    if (!existing) {
      byUrl.set(key, {
        id: key,
        title: cleanTitle,
        handle: safeAssetName(rawSlug),
        url: parsed.toString(),
        collectionHandle: input.collectionHandle,
        ...(candidate.productType ? { product_type: candidate.productType } : {}),
        ...(candidate.vendor ? { vendor: candidate.vendor } : {}),
        ...(candidate.priceText ? { priceText: candidate.priceText } : {}),
        ...(candidate.priceCents !== undefined ? { priceCents: candidate.priceCents } : {}),
        images: imageEntry,
      });
    } else {
      if (existing.images.length === 0 && imageEntry.length > 0) {
        existing.images = imageEntry;
      }
      if (existing.title === titleFromSlug(rawSlug) && cleanTitle !== existing.title) {
        existing.title = cleanTitle;
      }
      if (!existing.priceCents && candidate.priceCents) existing.priceCents = candidate.priceCents;
      if (!existing.priceText && candidate.priceText) existing.priceText = candidate.priceText;
    }
  };

  // 1. JSON-LD ItemList / Product cards
  const jsonLdNodes = extractJsonLdObjects(input.html);
  for (const node of jsonLdNodes) {
    const t = String(node["@type"] ?? "").toLowerCase();
    if (t === "itemlist" && Array.isArray(node["itemListElement"])) {
      for (const el of node["itemListElement"] as Array<Record<string, unknown>>) {
        const innerItem = (el["item"] as Record<string, unknown> | undefined) ?? el;
        const rawUrl = String(innerItem["url"] ?? el["url"] ?? innerItem["@id"] ?? "");
        const resolved = resolveHttpsUrl(rawUrl, baseUrl);
        if (!resolved) continue;
        const imgRaw = Array.isArray(innerItem["image"])
          ? innerItem["image"][0]
          : innerItem["image"];
        const imgUrl = typeof imgRaw === "string" ? resolveHttpsUrl(imgRaw, baseUrl) : null;
        upsertProduct({
          url: resolved,
          title: String(innerItem["name"] ?? el["name"] ?? ""),
          imageSrc: imgUrl,
        });
      }
    }
    if ((t === "product" || t === "productgroup") && typeof node["url"] === "string") {
      const resolved = resolveHttpsUrl(node["url"], baseUrl);
      if (resolved) {
        const imgRaw = Array.isArray(node["image"]) ? node["image"][0] : node["image"];
        const imgUrl = typeof imgRaw === "string" ? resolveHttpsUrl(imgRaw, baseUrl) : null;
        const offers = Array.isArray(node["offers"])
          ? (node["offers"][0] as Record<string, unknown>)
          : (node["offers"] as Record<string, unknown> | undefined);
        upsertProduct({
          url: resolved,
          title: String(node["name"] ?? ""),
          imageSrc: imgUrl,
          priceCents: offers ? parsePriceToCents(offers["price"]) : null,
        });
      }
    }
  }

  // 2. HTML product card anchors containing images
  const collectionPathPrefix = baseUrl.pathname.replace(/\/+$/, "").toLowerCase();
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of input.html.matchAll(anchorRegex)) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    if (!/<img\b/i.test(inner)) continue;

    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const rawHref = hrefMatch?.[1] ?? hrefMatch?.[2];
    if (!rawHref) continue;

    const resolved = resolveHttpsUrl(rawHref, baseUrl);
    if (!resolved) continue;
    const parsed = new URL(resolved);
    if (parsed.origin !== baseUrl.origin) continue;
    if (/\/page\/\d+|(?:^|[?&])page=\d+/i.test(resolved)) continue;

    const lowerPath = parsed.pathname.toLowerCase().replace(/\/+$/, "");
    if (!lowerPath || lowerPath === collectionPathPrefix) continue;
    const segs = lowerPath.split("/").filter(Boolean);
    if (segs.length === 0 || NON_CATALOG_SEGMENTS.has(segs[0] ?? "")) continue;
    // Skip shallow category links when inside a deeper product folder unless it matches a known product prefix
    const underCollection =
      collectionPathPrefix &&
      collectionPathPrefix !== "/" &&
      lowerPath.startsWith(`${collectionPathPrefix}/`);
    const looksLikeProductUrl =
      underCollection ||
      /\/(?:product|products|item|items|p|dp)\//i.test(lowerPath) ||
      segs.length >= 2;
    if (!looksLikeProductUrl && byUrl.size > 0) continue;

    const imgMatch = inner.match(/<img\b[^>]*>/i);
    let imageSrc: string | null = null;
    let imgAlt = "";
    if (imgMatch?.[0]) {
      const imgTag = imgMatch[0];
      imgAlt = decodeHtml(readAttr(imgTag, "alt") ?? "").trim();
      const cand =
        pickBestSrcsetCandidate(
          readAttr(imgTag, "srcset") ?? readAttr(imgTag, "data-srcset") ?? "",
        ) ??
        readAttr(imgTag, "data-src") ??
        readAttr(imgTag, "data-lazy-src") ??
        readAttr(imgTag, "src");
      if (cand) {
        const resolvedImg = resolveHttpsUrl(cand, baseUrl);
        if (resolvedImg && !UI_JUNK_IMAGE_PATTERN.test(resolvedImg)) {
          imageSrc = resolvedImg;
        }
      }
    }

    const headingMatch = inner.match(
      /<(?:h1|h2|h3|h4|strong|span|p)[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|h4|strong|span|p)>/i,
    );
    const titleCandidate =
      (headingMatch?.[1] ? stripTags(headingMatch[1]) : "") ||
      stripTags(inner) ||
      imgAlt ||
      decodeHtml(readAttr(attrs, "title") ?? readAttr(attrs, "aria-label") ?? "").trim();

    if (imageSrc || byUrl.has(canonicalUrlKey(resolved))) {
      upsertProduct({
        url: resolved,
        title: titleCandidate,
        imageSrc,
      });
    }
  }

  // 3. Pagination link detection
  let nextPageUrl: string | undefined;
  const nextRelMatch = input.html.match(
    /<link[^>]*rel\s*=\s*["']next["'][^>]*href\s*=\s*["']([^"']+)["'][^>]*>/i,
  );
  if (nextRelMatch?.[1]) {
    nextPageUrl = resolveHttpsUrl(nextRelMatch[1], baseUrl) ?? undefined;
  }
  if (!nextPageUrl) {
    const nextNum = page + 1;
    const nextHrefRegex = new RegExp(
      `href\\s*=\\s*["']([^"']*(?:/page/${nextNum}/?|[?&](?:page|paged)=${nextNum})(?:[&#][^"']*)?)["']`,
      "i",
    );
    const nextMatch = input.html.match(nextHrefRegex);
    if (nextMatch?.[1]) {
      nextPageUrl = resolveHttpsUrl(nextMatch[1], baseUrl) ?? undefined;
    }
  }

  let products = Array.from(byUrl.values());
  let hasMore = Boolean(nextPageUrl);

  // 4. Fallback to sitemap product URLs when HTML yields none (e.g. client-rendered SPA or sitemap page slicing)
  if (products.length === 0 && input.sitemapUrls && input.sitemapUrls.length > 0) {
    const matching = input.sitemapUrls.filter((rawUrl) => {
      try {
        const u = new URL(rawUrl);
        const cls = classifyPathCategory(u.pathname);
        return cls?.isLikelyProduct && cls.categorySlug === input.collectionHandle;
      } catch {
        return false;
      }
    });
    const start = (page - 1) * pageSize;
    const slice = matching.slice(start, start + pageSize);
    products = slice.map((prodUrl) => {
      const parsed = new URL(prodUrl);
      const slug = parsed.pathname.split("/").filter(Boolean).pop() ?? "product";
      return {
        id: canonicalUrlKey(prodUrl),
        title: titleFromSlug(slug),
        handle: safeAssetName(slug),
        url: prodUrl,
        collectionHandle: input.collectionHandle,
        images: [],
      };
    });
    hasMore = start + pageSize < matching.length;
  }

  return {
    products,
    hasMore,
    ...(nextPageUrl ? { nextPageUrl } : {}),
  };
}

export function extractProductDetailFromHtml(input: {
  html: string;
  productUrl: string;
}): UniversalProductDetail {
  const baseUrl = new URL(input.productUrl);
  const segs = baseUrl.pathname.split("/").filter(Boolean);
  const rawSlug = segs[segs.length - 1] ?? "product";
  const handle = safeAssetName(rawSlug);

  const jsonLdNodes = extractJsonLdObjects(input.html);
  const productNode = jsonLdNodes.find((node) => {
    const t = String(node["@type"] ?? "").toLowerCase();
    return t === "productgroup" || t === "product";
  });

  const h1Match = input.html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const ogTitleMatch = input.html.match(
    /<meta[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)["'][^>]*>/i,
  );
  const titleTagMatch = input.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const metaDescMatch = input.html.match(
    /<meta[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']+)["'][^>]*>/i,
  );

  const title =
    (typeof productNode?.["name"] === "string" && decodeHtml(productNode["name"]).trim()) ||
    (h1Match?.[1] && stripTags(h1Match[1])) ||
    (ogTitleMatch?.[1] && decodeHtml(ogTitleMatch[1]).trim()) ||
    (titleTagMatch?.[1] && decodeHtml(titleTagMatch[1]).split("|")[0]?.trim()) ||
    titleFromSlug(rawSlug);

  const description =
    (typeof productNode?.["description"] === "string" &&
      decodeHtml(productNode["description"]).trim()) ||
    (metaDescMatch?.[1] && decodeHtml(metaDescMatch[1]).trim()) ||
    "";

  const brandObj = productNode?.["brand"] as Record<string, unknown> | string | undefined;
  const vendor =
    (typeof brandObj === "string"
      ? brandObj
      : typeof brandObj?.["name"] === "string"
        ? brandObj["name"]
        : undefined) ?? baseUrl.hostname.replace(/^www\./, "");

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

  // Deduplicate high-resolution images by stem, keeping max width resolution!
  const bestImagesByStem = new Map<
    string,
    { url: string; alt?: string; widthHint: number; order: number }
  >();
  let imageOrder = 0;

  const registerImage = (rawCand: string, altText?: string) => {
    const resolved = resolveHttpsUrl(rawCand, baseUrl);
    if (!resolved || VIDEO_EXT_PATTERN.test(resolved) || NON_MEDIA_PATH_PATTERN.test(resolved)) {
      return;
    }
    if (UI_JUNK_IMAGE_PATTERN.test(resolved)) return;
    // Skip review avatars or blog thumbnails when clearly outside product media
    if (/\/(?:reviews|avatars|icons)\//i.test(resolved) && !/product/i.test(resolved)) return;

    const { stem, widthHint } = canonicalImageVariantStem(resolved);
    const existing = bestImagesByStem.get(stem);
    if (!existing || widthHint > existing.widthHint) {
      bestImagesByStem.set(stem, {
        url: resolved,
        alt: altText?.trim() || title,
        widthHint,
        order: existing?.order ?? (imageOrder += 1),
      });
    }
  };

  // Deduplicate videos
  const videosByKey = new Map<string, { url: string; poster?: string; label: string }>();
  const registerVideo = (rawCand: string, poster?: string, label = "Product Video") => {
    const resolved = resolveHttpsUrl(rawCand, baseUrl);
    if (!resolved) return;
    const key = canonicalUrlKey(resolved);
    if (!videosByKey.has(key)) {
      const resolvedPoster = poster ? (resolveHttpsUrl(poster, baseUrl) ?? undefined) : undefined;
      videosByKey.set(key, {
        url: resolved,
        ...(resolvedPoster ? { poster: resolvedPoster } : {}),
        label: `${label} ${videosByKey.size + 1}`,
      });
    }
  };

  // A. Extract JSON-LD images & variants & VideoObject
  const scanSchemaNode = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) scanSchemaNode(item);
      return;
    }
    if (typeof node === "object") {
      const rec = node as Record<string, unknown>;
      if (rec["image"] !== undefined) {
        const imgs = Array.isArray(rec["image"]) ? rec["image"] : [rec["image"]];
        for (const item of imgs) {
          if (typeof item === "string") registerImage(item, title);
          else if (
            item &&
            typeof item === "object" &&
            typeof (item as Record<string, unknown>)["url"] === "string"
          ) {
            registerImage(String((item as Record<string, unknown>)["url"]), title);
          }
        }
      }
      if (typeof rec["contentUrl"] === "string" && VIDEO_EXT_PATTERN.test(rec["contentUrl"])) {
        registerVideo(rec["contentUrl"], undefined, "Product Video");
      }
      if (Array.isArray(rec["hasVariant"])) scanSchemaNode(rec["hasVariant"]);
      if (rec["video"]) scanSchemaNode(rec["video"]);
    }
  };
  for (const node of jsonLdNodes) scanSchemaNode(node);

  // B. Extract HTML <video> & <source> tags
  for (const m of input.html.matchAll(/<video\b[^>]*>/gi)) {
    const tag = m[0];
    const src = readAttr(tag, "src") ?? readAttr(tag, "data-src");
    const poster = readAttr(tag, "poster") ?? undefined;
    if (src) registerVideo(src, poster, "Product Video");
  }
  for (const m of input.html.matchAll(/<source\b[^>]*>/gi)) {
    const tag = m[0];
    const typeAttr = (readAttr(tag, "type") ?? "").toLowerCase();
    const src = readAttr(tag, "src") ?? readAttr(tag, "data-src");
    const srcset = readAttr(tag, "srcset") ?? readAttr(tag, "data-srcset");
    if (src && (typeAttr.startsWith("video/") || VIDEO_EXT_PATTERN.test(src))) {
      registerVideo(src, undefined, "Product Video");
    } else if (srcset) {
      const best = pickBestSrcsetCandidate(srcset);
      if (best) registerImage(best, title);
    }
  }

  // C. Extract <meta property="og:video"> / <meta property="og:image">
  for (const m of input.html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const prop = (readAttr(tag, "property") ?? readAttr(tag, "name") ?? "").toLowerCase();
    const content = readAttr(tag, "content");
    if (!content) continue;
    if (prop === "og:video" || prop === "og:video:secure_url") {
      registerVideo(content, undefined, "Product Video");
    } else if (prop === "og:image" || prop === "og:image:secure_url") {
      registerImage(content, title);
    }
  }

  // D. Extract gallery <img> elements (prefer highest srcset width > data-zoom-image > data-large_image > data-src > src)
  for (const m of input.html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const wAttr = Number.parseInt(readAttr(tag, "width") ?? "", 10);
    const hAttr = Number.parseInt(readAttr(tag, "height") ?? "", 10);
    if ((wAttr > 0 && wAttr < 48) || (hAttr > 0 && hAttr < 48)) continue;

    const alt = decodeHtml(readAttr(tag, "alt") ?? "").trim() || title;
    const bestSrcset = pickBestSrcsetCandidate(
      readAttr(tag, "srcset") ?? readAttr(tag, "data-srcset") ?? "",
    );
    const bestCand =
      bestSrcset ??
      readAttr(tag, "data-zoom-image") ??
      readAttr(tag, "data-large_image") ??
      readAttr(tag, "data-original") ??
      readAttr(tag, "data-lazy-src") ??
      readAttr(tag, "data-src") ??
      readAttr(tag, "src");

    if (bestCand) {
      const resolved = resolveHttpsUrl(bestCand, baseUrl);
      if (resolved && IMAGE_EXT_PATTERN.test(resolved) === false && !/\/media\//i.test(resolved)) {
        // Still allow CDN query-parameter images (e.g. Unsplash, Cloudinary, Imgix)
        registerImage(bestCand, alt);
      } else {
        registerImage(bestCand, alt);
      }
    }
  }

  // Derive breadcrumb productType when available
  const crumbNode = jsonLdNodes.find(
    (n) => String(n["@type"] ?? "").toLowerCase() === "breadcrumblist",
  );
  let productType: string | undefined;
  if (crumbNode && Array.isArray(crumbNode["itemListElement"])) {
    const crumbs = crumbNode["itemListElement"] as Array<Record<string, unknown>>;
    if (crumbs.length >= 2) {
      const catCrumb = crumbs[crumbs.length - 2];
      if (typeof catCrumb?.["name"] === "string") productType = decodeHtml(catCrumb["name"]);
    }
  }

  const images = Array.from(bestImagesByStem.values())
    .sort((a, b) => a.order - b.order)
    .map(({ url, alt }) => ({ url, ...(alt ? { alt } : {}) }));

  return {
    id: canonicalUrlKey(input.productUrl),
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
    let message = `Website returned HTTP ${response.status}.`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error.trim()) message = payload.error;
    } catch {
      // Keep status error
    }
    throw new Error(message);
  }
  return (await response.json()) as UniversalDiscoveryPayload;
}

export async function fetchUniversalCollectionProducts(
  siteOrigin: string,
  collection: UniversalCollection,
  page: number,
  signal?: AbortSignal,
): Promise<UniversalProductsResponse> {
  const query = new URLSearchParams({
    type: "products",
    url: siteOrigin,
    handle: collection.handle,
    collectionUrl: collection.url,
    page: String(page),
  });
  const response = await fetch(`/api/non-shopify?${query.toString()}`, {
    headers: { Accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    let message = `Could not load products (HTTP ${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error.trim()) message = payload.error;
    } catch {
      // Keep status error
    }
    throw new Error(message);
  }
  return (await response.json()) as UniversalProductsResponse;
}

export async function fetchUniversalProductDetail(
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
    let message = `Could not inspect product page (HTTP ${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error.trim()) message = payload.error;
    } catch {
      // Keep status error
    }
    throw new Error(message);
  }
  return (await response.json()) as UniversalProductDetail;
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

export async function createUniversalProductsArchive(
  siteOrigin: string,
  collection: UniversalCollection,
  products: UniversalProductSummary[],
  onProgressRaw: (progress: ExportProgress) => void,
  signal?: AbortSignal,
  cleanOptions?: Partial<ArchiveCleanOptions>,
): Promise<{ blob: Blob; result: ExportResult }> {
  const onProgress = (update: ExportProgress) => onProgressRaw(withComputedProgress(update));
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

  const { default: JSZip } = await import("jszip");
  const zip: JSZip = new JSZip();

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
  let checked = 0;

  await runWithConcurrency(
    uniqueProducts,
    PRODUCT_DETAIL_CONCURRENCY,
    async (summary, idx) => {
      try {
        details[idx] = await fetchUniversalProductDetail(summary.url, signal);
      } catch (cause) {
        if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
          throw cause;
        }
        detailErrors[idx] = cause instanceof Error ? cause.message : "Could not read product page.";
      } finally {
        checked += 1;
        onProgress({
          product: checked,
          productCount: uniqueProducts.length,
          asset: 0,
          assetCount: 0,
          label: "Reading product pages…",
          phase: "details",
          filesDownloaded: 0,
          filesTotal: 0,
          filesSkipped: detailErrors.filter(Boolean).length,
          bytesDownloaded: 0,
        });
      }
    },
    signal,
  );

  let filesTotal = 0;
  for (const detail of details) {
    if (detail) filesTotal += detail.images.length + detail.videos.length;
  }

  let completedFiles = 0;
  let skippedFiles = detailErrors.filter(Boolean).length;
  let cleanedImages = 0;
  let adCreativesCreated = 0;
  let bytesDownloaded = 0;
  const failures: string[] = [];
  const seoRecords: ProductSeoRecord[] = [];
  const adKitRecords: ProductAdKitRecord[] = [];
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
      if (failures.length < 10) {
        failures.push(`${summary.title}: ${detailErrors[i] ?? "Could not inspect product page."}`);
      }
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
    const downloadedImagePaths: string[] = [];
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

          const relPath = replacePathExtension(
            asset.path,
            extensionFor(asset.url, finalContentType),
          );
          zip.file(
            `${productFolder}/${relPath}`,
            finalBytes,
            neutralizeDate ? { date: createCurrentZipDate() } : undefined,
          );
          completedFiles += 1;
          if (asset.kind === "image") {
            downloadedImagePaths.push(relPath);
            if (assetIdx === 0 || primaryImageSample === null) {
              primaryImageSample = { bytes: finalBytes, contentType: finalContentType };
            }
          }
        } catch (cause) {
          if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
            throw cause;
          }
          skippedFiles += 1;
          if (failures.length < 10) {
            failures.push(
              `${summary.title} (${asset.label}): ${cause instanceof Error ? cause.message : "Download failed."}`,
            );
          }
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
      const zipOpts = neutralizeDate ? { date: createCurrentZipDate() } : undefined;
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
          zip.file(`${productFolder}/${rel}`, feedCard.bytes, zipOpts);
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
          zip.file(`${productFolder}/${rel}`, pinCard.bytes, zipOpts);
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
          zip.file(`${productFolder}/${rel}`, storyCard.bytes, zipOpts);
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

    if (!neutralizeDate) {
      zip.file(
        `${productFolder}/product.json`,
        JSON.stringify(
          {
            title: detail.title,
            handle: detail.handle,
            url: detail.url,
            vendor: detail.vendor,
            sku: detail.sku ?? null,
            priceCents: detail.price ?? null,
            description: detail.description ?? "",
            images: detail.images,
            videos: detail.videos,
          },
          null,
          2,
        ),
      );
    }
  }

  if (includeSeoKit && seoRecords.length > 0) {
    const zipOpts = neutralizeDate ? { date: createCurrentZipDate() } : undefined;
    const brandCfg = { brandName, brandDomain };
    zip.file(`${collectionFolder}/seo-kit/seo-import.csv`, buildSeoKitCsv(seoRecords), zipOpts);
    zip.file(
      `${collectionFolder}/seo-kit/image-sitemap.xml`,
      buildImageSitemapXml(seoRecords, brandCfg),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/seo-kit/google-merchant-feed.tsv`,
      buildGoogleMerchantFeedTsv(seoRecords, brandCfg),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/seo-kit/indexnow-payload.json`,
      buildIndexNowPayload(seoRecords, brandCfg),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/seo-kit/shopify-head-snippets.html`,
      seoRecords
        .map((rec) => `<!-- ${rec.title} -->\n${buildShopifyHeadSnippet(rec, brandCfg)}`)
        .join("\n\n"),
      zipOpts,
    );
  }

  if (includeAdGrowthKit && adKitRecords.length > 0) {
    const zipOpts = neutralizeDate ? { date: createCurrentZipDate() } : undefined;
    const brandCfg = { brandName, brandDomain };
    zip.file(
      `${collectionFolder}/ad-growth-kit/START-HERE-AD-PLAYBOOK.md`,
      buildAdLaunchPlaybook(brandCfg, adKitRecords.length),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/ad-growth-kit/meta-instagram-ads.csv`,
      buildMetaAdsCsv(adKitRecords),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/ad-growth-kit/viral-reels-pinterest-kit.csv`,
      buildViralSocialCsv(adKitRecords),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/ad-growth-kit/google-ads-keywords.csv`,
      buildGoogleAdsCsv(adKitRecords),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/ad-growth-kit/google-ads-negative-keywords.txt`,
      buildNegativeKeywordsText(),
      zipOpts,
    );
    zip.file(
      `${collectionFolder}/ad-growth-kit/whatsapp-vip-concierge-scripts.txt`,
      buildWhatsappConciergeScripts(brandCfg),
      zipOpts,
    );
  }

  if (neutralizeDate) {
    const nowDate = createCurrentZipDate();
    for (const entry of Object.values(zip.files)) {
      entry.date = nowDate;
    }
  }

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

  const blob = await zip.generateAsync(
    {
      type: "blob",
      compression: "STORE",
      ...(neutralizeDate ? { comment: "" } : {}),
    },
    (meta) => {
      onProgress({
        product: uniqueProducts.length,
        productCount: uniqueProducts.length,
        asset: Math.round(meta.percent),
        assetCount: 100,
        label: `Creating ${collectionFolder}.zip`,
        phase: "archive",
        filesDownloaded: completedFiles,
        filesTotal,
        filesSkipped: skippedFiles,
        bytesDownloaded,
        archivePercent: Math.round(meta.percent),
      });
    },
  );

  return {
    blob,
    result: {
      files: completedFiles,
      skipped: skippedFiles,
      products: uniqueProducts.length,
      ...(failures.length > 0 ? { failures } : {}),
      ...(stripImageMetadata ? { cleanedImages } : {}),
      ...(includeSeoKit ? { seoKitIncluded: seoRecords.length > 0 } : {}),
      ...(includeAdGrowthKit ? { adKitIncluded: adKitRecords.length > 0, adCreativesCreated } : {}),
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

  const onProgress = (update: ExportProgress) => onProgressRaw(withComputedProgress(update));
  const { default: JSZip } = await import("jszip");
  const combinedZip = new JSZip();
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

  for (const [idx, selection] of validSelections.entries()) {
    const colOpts: Partial<ArchiveCleanOptions> = {
      ...cleanOptions,
      customFolderName: undefined,
    };
    let localBytes = 0;
    const { blob, result } = await createUniversalProductsArchive(
      siteOrigin,
      selection.collection,
      selection.products,
      (u) => {
        localBytes = Math.max(localBytes, u.bytesDownloaded ?? 0);
        onProgress({
          product: Math.min(totalProducts, doneProducts + u.product),
          productCount: totalProducts,
          asset: u.asset,
          assetCount: u.assetCount,
          label: `${selection.collection.title} · ${u.label}`,
          ...(u.phase ? { phase: u.phase } : {}),
          filesDownloaded: doneFiles + (u.filesDownloaded ?? 0),
          ...(u.filesTotal !== undefined ? { filesTotal: u.filesTotal } : {}),
          filesSkipped: skippedFiles + (u.filesSkipped ?? 0),
          bytesDownloaded: bytesDownloaded + localBytes,
        });
      },
      signal,
      colOpts,
    );
    bytesDownloaded += localBytes;
    const { default: InnerZip } = await import("jszip");
    const loaded = await InnerZip.loadAsync(blob);
    const colSubfolder = cleanOptions?.removeSourceFootprint
      ? `collection-${String(idx + 1).padStart(padWidth, "0")}`
      : safeAssetName(selection.collection.handle);
    const targetPrefix = customRoot ? `${customRoot}/${colSubfolder}` : colSubfolder;

    for (const entry of Object.values(loaded.files)) {
      if (entry.dir) continue;
      const parts = entry.name.split("/");
      const rel = parts.length > 1 ? parts.slice(1).join("/") : entry.name;
      combinedZip.file(
        `${targetPrefix}/${rel}`,
        await entry.async("uint8array"),
        cleanOptions?.removeSourceFootprint
          ? { date: createCurrentZipDate() }
          : { date: entry.date },
      );
    }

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

  const finalBlob = await combinedZip.generateAsync({
    type: "blob",
    compression: "STORE",
    ...(cleanOptions?.removeSourceFootprint ? { comment: "" } : {}),
  });

  return {
    blob: finalBlob,
    result: {
      files: doneFiles,
      skipped: skippedFiles,
      products: doneProducts,
      ...(failures.length > 0 ? { failures } : {}),
      ...(cleanOptions?.stripImageMetadata ? { cleanedImages } : {}),
      ...(seoKitIncluded ? { seoKitIncluded } : {}),
      ...(adKitIncluded ? { adKitIncluded, adCreativesCreated } : {}),
    },
  };
}
