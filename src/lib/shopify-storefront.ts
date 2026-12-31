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
  type ImageFrameMode,
  type ImageOutputFormat,
  type ImageTransformOptions,
} from "@/lib/image-forensics";
import {
  buildGoogleMerchantFeedTsv,
  buildImageSitemapXml,
  buildIndexNowPayload,
  buildProductSeoRecord,
  buildSeoKitCsv,
  buildShopifyHeadSnippet,
  DEFAULT_BRAND_SEO,
  normalizeBrandDomain,
  normalizeBrandName,
  slugifySeo,
  stripSourceBrandText,
  type ProductSeoRecord,
} from "@/lib/seo-kit";
import { stripVideoContainerMetadata } from "@/lib/video-forensics";

const envDefaultStore =
  typeof import.meta !== "undefined" && import.meta.env?.["VITE_DEFAULT_STORE_URL"]
    ? String(import.meta.env["VITE_DEFAULT_STORE_URL"]).trim()
    : "";

export const DEFAULT_STORE_URL = envDefaultStore || "https://stienhardt.com";
export const SHOPIFY_PAGE_SIZE = 24;
const SHOPIFY_COLLECTIONS_PAGE_SIZE = 250;
const MAX_COLLECTIONS_PAGES = 20;
const ASSET_DOWNLOAD_CONCURRENCY = 4;
const PRODUCT_DETAIL_CONCURRENCY = 4;

export type ShopifyCollection = {
  id: number;
  title: string;
  handle: string;
  products_count: number;
  image: { src: string; alt?: string | null } | null;
};

export type CollectionProductSelection = {
  collection: ShopifyCollection;
  products: ShopifyProductSummary[];
};

export type ShopifyProductSummary = {
  id: number;
  title: string;
  handle: string;
  product_type?: string;
  vendor?: string;
  tags?: string[] | string;
  variants?: Array<{ id?: number; title?: string; sku?: string; price?: string }>;
  images: Array<{ src: string; alt?: string | null }>;
};

export type ShopifyVideoSource = {
  format?: string;
  height?: number;
  width?: number;
  mime_type?: string;
  url: string;
};

export type ShopifyMedia = {
  id: number;
  alt?: string | null;
  media_type: string;
  src?: string;
  width?: number;
  height?: number;
  preview_image?: { src: string };
  sources?: ShopifyVideoSource[];
};

export type ShopifyProductDetail = Omit<ShopifyProductSummary, "images"> & {
  type?: string;
  description?: string;
  price?: number;
  images?: Array<string | { src: string; alt?: string | null }>;
  media?: ShopifyMedia[];
};

export type ProductAsset = {
  url: string;
  path: string;
  label: string;
  kind: "image" | "video";
};

export type ExportProgress = {
  product: number;
  productCount: number;
  asset: number;
  assetCount: number;
  label: string;
  phase?: "products" | "details" | "media" | "archive";
  filesDownloaded?: number;
  filesTotal?: number;
  filesSkipped?: number;
  filesPending?: number;
  productsPending?: number;
  percent?: number;
  bytesDownloaded?: number;
  archivePercent?: number;
};

export function computeExportProgressPercent(progress: ExportProgress): number {
  const productRatio =
    progress.productCount > 0
      ? Math.min(1, Math.max(0, progress.product / progress.productCount))
      : 0;
  const totalFiles = progress.filesTotal ?? 0;
  const processedFiles = (progress.filesDownloaded ?? 0) + (progress.filesSkipped ?? 0);
  const filesRatio = totalFiles > 0 ? Math.min(1, Math.max(0, processedFiles / totalFiles)) : 0;

  if (progress.phase === "products") {
    return Math.min(10, Math.round(productRatio * 10));
  }
  if (progress.phase === "details") {
    return 10 + Math.round(productRatio * 15);
  }
  if (progress.phase === "media") {
    return 25 + Math.round((totalFiles > 0 ? filesRatio : productRatio) * 60);
  }
  if (progress.phase === "archive") {
    return Math.min(100, 85 + Math.round(((progress.archivePercent ?? 0) / 100) * 15));
  }
  return Math.round(productRatio * 100);
}

export function withComputedProgress(progress: ExportProgress): ExportProgress {
  const totalFiles = progress.filesTotal ?? 0;
  const doneFiles = progress.filesDownloaded ?? 0;
  const skippedFiles = progress.filesSkipped ?? 0;
  const filesPending = Math.max(0, totalFiles - doneFiles - skippedFiles);
  const productsPending = Math.max(0, progress.productCount - progress.product);
  const percent = computeExportProgressPercent(progress);
  return {
    ...progress,
    filesPending,
    productsPending,
    percent,
  };
}

export type ArchiveFilenameMode = "original" | "neutral" | "seo";

export type ArchiveCleanOptions = {
  stripImageMetadata: boolean;
  cleanFilenames: boolean;
  removeSourceFootprint: boolean;
  outputFormat?: ImageOutputFormat | undefined;
  maxDimension?: number | undefined;
  frameMode?: ImageFrameMode | undefined;
  filenameMode?: ArchiveFilenameMode | undefined;
  includeSeoKit?: boolean | undefined;
  includeAdGrowthKit?: boolean | undefined;
  brandName?: string | undefined;
  brandDomain?: string | undefined;
  imageNamePrefix?: string | undefined;
  injectBrandOwnership?: boolean | undefined;
  customFolderName?: string | undefined;
  maxPartBytes?: number | undefined;
  onPartReady?: ((part: ChunkedZipPart) => void | Promise<void>) | undefined;
};

export const FULL_CLEAN_OPTIONS: ArchiveCleanOptions = {
  stripImageMetadata: true,
  cleanFilenames: true,
  removeSourceFootprint: true,
};

export const DEFAULT_SEO_CLEAN_OPTIONS: ArchiveCleanOptions = {
  stripImageMetadata: true,
  cleanFilenames: true,
  removeSourceFootprint: true,
  outputFormat: "webp",
  maxDimension: 1600,
  frameMode: "original",
  filenameMode: "seo",
  includeSeoKit: true,
  includeAdGrowthKit: true,
  brandName: DEFAULT_BRAND_SEO.brandName,
  brandDomain: DEFAULT_BRAND_SEO.brandDomain,
};

export const NO_CLEAN_OPTIONS: ArchiveCleanOptions = {
  stripImageMetadata: false,
  cleanFilenames: false,
  removeSourceFootprint: false,
  outputFormat: "original",
  maxDimension: 0,
  frameMode: "original",
  filenameMode: "original",
  includeSeoKit: false,
  includeAdGrowthKit: false,
  brandName: DEFAULT_BRAND_SEO.brandName,
  brandDomain: DEFAULT_BRAND_SEO.brandDomain,
};

export function createCurrentZipDate(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      now.getHours(),
      now.getMinutes(),
      now.getSeconds(),
    ),
  );
}

export const NEUTRAL_ZIP_DATE = new Date(Date.UTC(2000, 0, 1, 0, 0, 0));

export type ExportResult = {
  files: number;
  skipped: number;
  products: number;
  failures?: string[];
  cleanedImages?: number;
  seoKitIncluded?: boolean;
  adKitIncluded?: boolean;
  adCreativesCreated?: number;
  parts?: ChunkedZipPart[];
  partCount?: number;
};

export function resolveFilenameMode(options?: Partial<ArchiveCleanOptions>): ArchiveFilenameMode {
  if (options?.filenameMode) return options.filenameMode;
  return options?.cleanFilenames ? "neutral" : "original";
}

export function sanitizeDownloadFolderName(value: string, fallback = "studio-export"): string {
  const withoutControls = Array.from(value.trim())
    .map((ch) => (ch.charCodeAt(0) < 32 ? "-" : ch))
    .join("");
  const cleaned = withoutControls
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 64)
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return cleaned;
}

export function getArchiveDownloadFilename(
  collectionHandle: string,
  options?: Partial<ArchiveCleanOptions>,
): string {
  const customFolder = options?.customFolderName?.trim();
  if (customFolder) {
    return `${sanitizeDownloadFolderName(customFolder, "studio-export")}.zip`;
  }
  const mode = resolveFilenameMode(options);
  if (mode === "seo") {
    const rawPrefix =
      options?.imageNamePrefix !== undefined ? options.imageNamePrefix : (options?.brandName ?? "");
    const prefixSlug = slugifySeo(
      rawPrefix.trim() || normalizeBrandName(options?.brandName ?? ""),
      32,
    );
    return `${prefixSlug}-seo-export.zip`;
  }
  if (mode === "neutral") {
    return "studio-export-clean.zip";
  }
  return `${safeAssetName(collectionHandle)}-media.zip`;
}

const LEGACY_SHOPIFY_SIZE_SUFFIX =
  /(?:_(?:pico|icon|thumb|small|compact|medium|large|grande|master|\d+x\d*|x\d+)(?:_crop_(?:top|center|bottom|left|right))?(?:@[23]x)?)(?=\.[a-zA-Z0-9]{2,5}$)/i;

function normalizeStoreUrl(value: string): URL {
  const candidate = value.trim();
  if (!candidate) {
    throw new Error("Enter a valid Shopify storefront address.");
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate.includes("://") ? candidate : `https://${candidate}`);
  } catch {
    throw new Error("Enter a valid Shopify storefront address.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Enter a valid Shopify storefront address.");
  }
  if (parsed.username || parsed.password || !parsed.hostname.includes(".")) {
    throw new Error("Enter a valid Shopify storefront address.");
  }
  parsed.protocol = "https:";
  parsed.pathname = "/";
  parsed.search = "";
  parsed.hash = "";
  return parsed;
}

export function getStoreOrigin(value: string): string {
  return normalizeStoreUrl(value).origin;
}

export function parseStoreLinkTarget(value: string): {
  origin: string;
  collectionHandle?: string;
  productHandle?: string;
} {
  const trimmed = value.trim();
  const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  const origin = normalizeStoreUrl(trimmed).origin;
  const colMatch = parsed.pathname.match(/\/collections\/([^/?#]+)/i);
  const prodMatch = parsed.pathname.match(/\/products\/([^/?#]+)/i);
  return {
    origin,
    ...(colMatch?.[1] ? { collectionHandle: decodeURIComponent(colMatch[1]) } : {}),
    ...(prodMatch?.[1] ? { productHandle: decodeURIComponent(prodMatch[1]) } : {}),
  };
}

export function normalizeMediaUrl(value: string, storeOrigin?: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (storeOrigin && trimmed.startsWith("/")) {
    return new URL(trimmed, storeOrigin).toString();
  }
  return trimmed;
}

export function getHighResolutionImageUrl(value: string, storeOrigin?: string): string {
  const normalized = normalizeMediaUrl(value, storeOrigin);
  if (!normalized) return "";
  try {
    const url = new URL(normalized, storeOrigin);
    ["width", "height", "crop", "pad_color", "scale", "quality"].forEach((key) =>
      url.searchParams.delete(key),
    );
    url.pathname = url.pathname.replace(LEGACY_SHOPIFY_SIZE_SUFFIX, "");
    return url.toString();
  } catch {
    return normalized;
  }
}

export function getBestMp4Source(
  sources: ShopifyVideoSource[],
  storeOrigin?: string,
): ShopifyVideoSource | undefined {
  const best = sources
    .filter((source) => Boolean(source.url))
    .filter(
      (source) =>
        source.format?.toLowerCase() === "mp4" || source.mime_type?.toLowerCase() === "video/mp4",
    )
    .sort((a, b) => {
      const heightDiff = (b.height ?? 0) - (a.height ?? 0);
      if (heightDiff !== 0) return heightDiff;
      return (b.width ?? 0) - (a.width ?? 0);
    })[0];

  if (!best) return undefined;
  return {
    ...best,
    url: normalizeMediaUrl(best.url, storeOrigin),
  };
}

export function safeAssetName(value: string): string {
  return (
    value
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "asset"
  );
}

export function extensionFor(url: string, contentType?: string): string {
  const normalizedType = contentType?.toLowerCase() ?? "";
  if (normalizedType.includes("image/webp")) return "webp";
  if (normalizedType.includes("image/png")) return "png";
  if (normalizedType.includes("image/jpeg") || normalizedType.includes("image/jpg")) return "jpg";
  if (normalizedType.includes("image/avif")) return "avif";
  if (normalizedType.includes("image/gif")) return "gif";
  if (normalizedType.includes("image/svg")) return "svg";
  if (normalizedType.includes("video/mp4")) return "mp4";
  if (normalizedType.includes("video/webm")) return "webm";
  if (normalizedType.includes("video/quicktime")) return "mov";

  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (match?.[1]) return match[1].toLowerCase();
  } catch {
    // Fall back to default extension below.
  }
  return "jpg";
}

function createAbortError(): Error {
  const error = new Error("Export cancelled.");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

async function readProxyJson<T>(
  params: Record<string, string | number>,
  signal?: AbortSignal,
): Promise<T> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    query.set(key, String(value));
  }
  const response = await fetch(`/api/shopify?${query.toString()}`, {
    headers: { Accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    let message = `The store returned ${response.status}. Check the address and try again.`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error.trim()) {
        message = payload.error;
      }
    } catch {
      // Keep default status message when error body is not JSON.
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export async function fetchCollections(
  store: string,
  signal?: AbortSignal,
): Promise<ShopifyCollection[]> {
  const origin = getStoreOrigin(store);
  const allCollections: ShopifyCollection[] = [];
  const seenIds = new Set<number>();

  for (let page = 1; page <= MAX_COLLECTIONS_PAGES; page += 1) {
    throwIfAborted(signal);
    const data = await readProxyJson<{ collections?: ShopifyCollection[] }>(
      {
        store: origin,
        type: "collections",
        limit: SHOPIFY_COLLECTIONS_PAGE_SIZE,
        page,
      },
      signal,
    );
    const batch = data.collections ?? [];
    for (const collection of batch) {
      if (!seenIds.has(collection.id)) {
        seenIds.add(collection.id);
        allCollections.push(collection);
      }
    }
    if (batch.length < SHOPIFY_COLLECTIONS_PAGE_SIZE) break;
  }

  return allCollections;
}

export async function fetchCollectionProducts(
  store: string,
  handle: string,
  page: number,
  signal?: AbortSignal,
): Promise<ShopifyProductSummary[]> {
  const origin = getStoreOrigin(store);
  const data = await readProxyJson<{ products?: ShopifyProductSummary[] }>(
    {
      store: origin,
      type: "products",
      handle,
      limit: SHOPIFY_PAGE_SIZE,
      page,
    },
    signal,
  );
  return data.products ?? [];
}

export async function fetchProductDetail(
  store: string,
  handle: string,
  signal?: AbortSignal,
): Promise<ShopifyProductDetail> {
  const origin = getStoreOrigin(store);
  return readProxyJson<ShopifyProductDetail>(
    {
      store: origin,
      type: "product",
      handle,
    },
    signal,
  );
}

export function getProductAssets(
  detail: ShopifyProductDetail,
  store: string,
  cleanFilenames: boolean | { mode: ArchiveFilenameMode; seoPrefix?: string } = false,
): ProductAsset[] {
  const origin = getStoreOrigin(store);
  const imageUrls = new Set<string>();
  const videoUrls = new Set<string>();
  const videos: Array<{ url: string; height: number }> = [];

  for (const media of detail.media ?? []) {
    if (media.media_type === "image" && media.src) {
      const highRes = getHighResolutionImageUrl(media.src, origin);
      if (highRes) imageUrls.add(highRes);
    }
    if (media.media_type === "video") {
      const best = getBestMp4Source(media.sources ?? [], origin);
      if (best?.url && !videoUrls.has(best.url)) {
        videoUrls.add(best.url);
        videos.push({ url: best.url, height: best.height ?? 0 });
      }
    }
  }

  if (imageUrls.size === 0) {
    for (const image of detail.images ?? []) {
      const rawSrc = typeof image === "string" ? image : image?.src;
      if (rawSrc) {
        const highRes = getHighResolutionImageUrl(rawSrc, origin);
        if (highRes) imageUrls.add(highRes);
      }
    }
  }

  const mode: ArchiveFilenameMode =
    typeof cleanFilenames === "boolean"
      ? cleanFilenames
        ? "neutral"
        : "original"
      : cleanFilenames.mode;
  const seoPrefix =
    typeof cleanFilenames === "object" && cleanFilenames.seoPrefix
      ? cleanFilenames.seoPrefix
      : safeAssetName(detail.handle);
  const slug = safeAssetName(detail.handle);

  const imageAssets: ProductAsset[] = Array.from(imageUrls).map((url, index) => {
    const seq = String(index + 1).padStart(2, "0");
    const ext = extensionFor(url);
    const path =
      mode === "seo"
        ? `images/${seoPrefix}-${seq}.${ext}`
        : mode === "neutral"
          ? `images/image-${seq}.${ext}`
          : `images/${seq}-${slug}.${ext}`;
    return {
      url,
      path,
      label: `Image ${index + 1}`,
      kind: "image",
    };
  });
  const videoAssets: ProductAsset[] = videos.map((video, index) => {
    const seq = String(index + 1).padStart(2, "0");
    const path =
      mode === "seo"
        ? `videos/${seoPrefix}-${seq}.mp4`
        : mode === "neutral"
          ? `videos/video-${seq}.mp4`
          : `videos/${seq}-${slug}${video.height > 0 ? `-${video.height}p` : ""}.mp4`;
    return {
      url: video.url,
      path,
      label: video.height > 0 ? `Video ${index + 1} · ${video.height}p` : `Video ${index + 1}`,
      kind: "video",
    };
  });
  return [...imageAssets, ...videoAssets];
}

async function readMediaResponse(
  response: Response,
  onBytesReceived?: (bytes: number) => void,
): Promise<Uint8Array> {
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    onBytesReceived?.(bytes.byteLength);
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      totalBytes += value.byteLength;
      onBytesReceived?.(value.byteLength);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function fetchMediaBytes(
  url: string,
  signal?: AbortSignal,
  onBytesReceived?: (bytes: number) => void,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  throwIfAborted(signal);
  try {
    const direct = await fetch(url, signal ? { signal } : undefined);
    if (direct.ok) {
      return {
        bytes: await readMediaResponse(direct, onBytesReceived),
        contentType: direct.headers.get("content-type") ?? "",
      };
    }
  } catch (cause) {
    if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
      throw createAbortError();
    }
    // Fall back to same-origin streaming proxy when CORS blocks direct browser access.
  }

  throwIfAborted(signal);
  const proxied = await fetch(
    `/api/media?url=${encodeURIComponent(url)}`,
    signal ? { signal } : undefined,
  );
  if (!proxied.ok) {
    let message = `File returned ${proxied.status}`;
    try {
      const payload = (await proxied.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error.trim()) message = payload.error;
    } catch {
      // Keep the HTTP status when the proxy response is not JSON.
    }
    throw new Error(message);
  }
  return {
    bytes: await readMediaResponse(proxied, onBytesReceived),
    contentType: proxied.headers.get("content-type") ?? "",
  };
}

export function replacePathExtension(filePath: string, extension: string): string {
  if (/\.[^./]+$/.test(filePath)) {
    return filePath.replace(/\.[^./]+$/, `.${extension}`);
  }
  return `${filePath}.${extension}`;
}

async function writeZipTextOrBytes(
  writer: ChunkedZipWriter,
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  await writer.addFile(path, bytes);
}

async function addRemoteFile(
  writer: ChunkedZipWriter,
  url: string,
  targetPath: string,
  options: {
    kind: "image" | "video";
    stripImageMetadata: boolean;
    imageTransform?: ImageTransformOptions | undefined;
    brandOwnership?: CleanBrandOwnership | undefined;
    neutralizeDate: boolean;
    returnBytes?: boolean;
    signal?: AbortSignal | undefined;
    onBytesReceived?: ((bytes: number) => void) | undefined;
  },
): Promise<{ path: string; cleaned: boolean; bytes?: Uint8Array; contentType?: string }> {
  const { bytes, contentType } = await fetchMediaBytes(
    url,
    options.signal,
    options.onBytesReceived,
  );
  throwIfAborted(options.signal);

  let finalBytes: Uint8Array = bytes;
  let finalContentType = contentType;
  let cleaned = false;

  const hasTransform =
    options.imageTransform &&
    ((options.imageTransform.outputFormat && options.imageTransform.outputFormat !== "original") ||
      (options.imageTransform.maxDimension && options.imageTransform.maxDimension > 0) ||
      (options.imageTransform.frameMode && options.imageTransform.frameMode !== "original"));

  if (options.kind === "image" && (options.stripImageMetadata || hasTransform)) {
    const sanitized = await sanitizeImageBytes(bytes, contentType, options.imageTransform);
    throwIfAborted(options.signal);
    finalBytes = options.brandOwnership
      ? injectCleanBrandOwnership(sanitized.bytes, sanitized.mimeType, options.brandOwnership)
      : sanitized.bytes;
    finalContentType = sanitized.mimeType;
    cleaned = true;
  } else if (options.kind === "video" && options.stripImageMetadata) {
    finalBytes = stripVideoContainerMetadata(bytes, contentType);
    cleaned = true;
  }

  const resolvedPath = replacePathExtension(targetPath, extensionFor(url, finalContentType));
  await writer.addFile(resolvedPath, finalBytes);
  return options.returnBytes
    ? { path: resolvedPath, cleaned, bytes: finalBytes, contentType: finalContentType }
    : { path: resolvedPath, cleaned };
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
      throwIfAborted(signal);
      const current = cursor;
      cursor += 1;
      const item = items.at(current);
      if (item !== undefined) {
        await worker(item, current);
      }
    }
  });
  await Promise.all(workers);
}

function getCollectionArchiveFolder(
  collection: ShopifyCollection,
  options?: Partial<ArchiveCleanOptions>,
): string {
  const customFolder = options?.customFolderName?.trim();
  if (customFolder) {
    return sanitizeDownloadFolderName(customFolder, "studio-export");
  }
  const filenameMode = resolveFilenameMode(options);
  if (filenameMode === "seo") {
    return slugifySeo(normalizeBrandName(options?.brandName ?? ""), 28);
  }
  if (filenameMode === "neutral") return "clean-media";
  return safeAssetName(collection.handle);
}

export async function createProductsArchive(
  store: string,
  collection: ShopifyCollection,
  products: ShopifyProductSummary[],
  onProgressRaw: (progress: ExportProgress) => void,
  signal?: AbortSignal,
  cleanOptions?: Partial<ArchiveCleanOptions>,
  sharedTarget?: { writer: ChunkedZipWriter; collectionFolderOverride: string },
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
  const includeSeoKit = Boolean(cleanOptions?.includeSeoKit);
  const includeAdGrowthKit = Boolean(cleanOptions?.includeAdGrowthKit);
  const imageTransform: ImageTransformOptions | undefined =
    cleanOptions?.outputFormat || cleanOptions?.maxDimension || cleanOptions?.frameMode
      ? {
          outputFormat: cleanOptions.outputFormat ?? "original",
          maxDimension: cleanOptions.maxDimension ?? 0,
          frameMode: cleanOptions.frameMode ?? "original",
        }
      : undefined;

  const clean: ArchiveCleanOptions = {
    stripImageMetadata: Boolean(cleanOptions?.stripImageMetadata),
    cleanFilenames: filenameMode !== "original",
    removeSourceFootprint: Boolean(cleanOptions?.removeSourceFootprint),
    outputFormat: imageTransform?.outputFormat,
    maxDimension: imageTransform?.maxDimension,
    frameMode: imageTransform?.frameMode,
    filenameMode,
    includeSeoKit,
    includeAdGrowthKit,
    brandName,
    brandDomain,
  };

  const origin = getStoreOrigin(store);
  const collectionFolder =
    sharedTarget?.collectionFolderOverride || getCollectionArchiveFolder(collection, cleanOptions);
  const writer =
    sharedTarget?.writer ??
    new ChunkedZipWriter({
      baseZipName: getArchiveDownloadFilename(collection.handle, cleanOptions),
      maxPartBytes: cleanOptions?.maxPartBytes,
      neutralizeTimestamps: clean.removeSourceFootprint,
      emptyComment: clean.removeSourceFootprint,
      onPartReady: cleanOptions?.onPartReady,
      onArchiveProgress: (pct) => {
        onProgress({
          product: uniqueProducts.length,
          productCount: uniqueProducts.length,
          asset: pct,
          assetCount: 100,
          label: "Creating ZIP archive",
          phase: "archive",
          filesDownloaded: completedFiles,
          filesTotal,
          filesSkipped: skippedFiles,
          bytesDownloaded,
          archivePercent: pct,
        });
      },
    });
  let completedFiles = 0;
  let skippedFiles = 0;
  let cleanedImages = 0;
  let adCreativesCreated = 0;
  let bytesDownloaded = 0;
  let lastByteProgressAt = 0;
  const failures: string[] = [];
  const recordFailure = (message: string) => {
    if (failures.length < 10) failures.push(message);
  };
  const seoRecords: ProductSeoRecord[] = [];
  const adKitRecords: ProductAdKitRecord[] = [];

  const uniqueProducts: ShopifyProductSummary[] = [];
  const seenHandles = new Set<string>();
  for (const product of products) {
    if (!seenHandles.has(product.handle)) {
      seenHandles.add(product.handle);
      uniqueProducts.push(product);
    }
  }

  let filesTotal = 0;
  onProgress({
    product: 0,
    productCount: uniqueProducts.length,
    asset: 0,
    assetCount: 0,
    label: "Checking product information",
    phase: "details",
    filesDownloaded: 0,
    filesTotal,
    filesSkipped: 0,
    bytesDownloaded: 0,
  });

  const productDetails: Array<ShopifyProductDetail | undefined> = new Array(uniqueProducts.length);
  const productDetailErrors: Array<string | undefined> = new Array(uniqueProducts.length);
  let checkedProducts = 0;
  await runWithConcurrency(
    uniqueProducts,
    PRODUCT_DETAIL_CONCURRENCY,
    async (summary, productIndex) => {
      try {
        productDetails[productIndex] = await fetchProductDetail(origin, summary.handle, signal);
      } catch (cause) {
        if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
          throw createAbortError();
        }
        productDetailErrors[productIndex] =
          cause instanceof Error && cause.message.trim()
            ? cause.message
            : "Could not read product details.";
      } finally {
        checkedProducts += 1;
        onProgress({
          product: checkedProducts,
          productCount: uniqueProducts.length,
          asset: 0,
          assetCount: 0,
          label: "Checking product information",
          phase: "details",
          filesDownloaded: 0,
          filesTotal: 0,
          filesSkipped: productDetailErrors.filter(Boolean).length,
          bytesDownloaded: 0,
        });
      }
    },
    signal,
  );

  filesTotal = collection.image?.src ? 1 : 0;
  for (const detail of productDetails) {
    if (detail) filesTotal += getProductAssets(detail, origin).length;
  }
  skippedFiles = productDetailErrors.filter(Boolean).length;
  onProgress({
    product: 0,
    productCount: uniqueProducts.length,
    asset: 0,
    assetCount: 0,
    label: "Product details ready",
    phase: "media",
    filesDownloaded: 0,
    filesTotal,
    filesSkipped: skippedFiles,
    bytesDownloaded: 0,
  });

  const folderPadWidth = Math.max(2, String(uniqueProducts.length).length);
  const usedFolderNames = new Set<string>();
  const reserveUniqueSlug = (base: string): string => {
    let candidate = base || "item";
    let suffix = 2;
    while (usedFolderNames.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    usedFolderNames.add(candidate);
    return candidate;
  };

  for (let productIndex = 0; productIndex < uniqueProducts.length; productIndex += 1) {
    throwIfAborted(signal);
    const summary = uniqueProducts.at(productIndex);
    if (!summary) continue;

    onProgress({
      product: productIndex + 1,
      productCount: uniqueProducts.length,
      asset: 0,
      assetCount: 0,
      label: `Preparing ${summary.title}`,
      phase: "media",
      filesDownloaded: completedFiles,
      filesTotal,
      filesSkipped: skippedFiles,
      bytesDownloaded,
    });

    const detail = productDetails[productIndex];
    if (!detail) {
      recordFailure(
        `${summary.title}: ${productDetailErrors[productIndex] ?? "Could not read product details."}`,
      );
      continue;
    }

    try {
      const sourceVendor = detail.vendor ?? summary.vendor ?? null;
      const cleanSeoTitle = stripSourceBrandText(detail.title, sourceVendor, origin);
      const seoBaseHandle = slugifySeo(cleanSeoTitle, 52);

      let productFolder: string;
      let folderRelativeName: string;
      let seoHandle: string;

      if (filenameMode === "seo") {
        seoHandle = reserveUniqueSlug(seoBaseHandle);
        folderRelativeName = seoHandle;
        productFolder = `${collectionFolder}/${seoHandle}`;
      } else if (filenameMode === "neutral") {
        const seq = String(productIndex + 1).padStart(folderPadWidth, "0");
        seoHandle = seoBaseHandle;
        folderRelativeName = `item-${seq}`;
        productFolder = `${collectionFolder}/${folderRelativeName}`;
      } else {
        const uniqueOriginal = reserveUniqueSlug(safeAssetName(summary.handle));
        seoHandle = seoBaseHandle;
        folderRelativeName = `products/${uniqueOriginal}`;
        productFolder = `${collectionFolder}/${folderRelativeName}`;
      }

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
      const assets = getProductAssets(detail, origin, {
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

      let primaryImageSample: { bytes: Uint8Array; contentType: string; path: string } | null =
        null;
      let processedAssets = 0;
      await runWithConcurrency(
        assets,
        ASSET_DOWNLOAD_CONCURRENCY,
        async (asset, assetIndex) => {
          try {
            const capturePrimary = includeAdGrowthKit && asset.kind === "image" && assetIndex === 0;
            const saved = await addRemoteFile(writer, asset.url, `${productFolder}/${asset.path}`, {
              kind: asset.kind,
              stripImageMetadata: clean.stripImageMetadata,
              imageTransform,
              brandOwnership,
              neutralizeDate: clean.removeSourceFootprint,
              returnBytes: capturePrimary,
              signal,
              onBytesReceived: (byteCount) => {
                bytesDownloaded += byteCount;
                const now = Date.now();
                if (now - lastByteProgressAt < 120) return;
                lastByteProgressAt = now;
                onProgress({
                  product: productIndex + 1,
                  productCount: uniqueProducts.length,
                  asset: processedAssets,
                  assetCount: assets.length,
                  label: `Downloading ${summary.title} · ${asset.label}`,
                  phase: "media",
                  filesDownloaded: completedFiles,
                  filesTotal,
                  filesSkipped: skippedFiles,
                  bytesDownloaded,
                });
              },
            });
            const savedRelativePath = saved.path.startsWith(`${productFolder}/`)
              ? saved.path.slice(productFolder.length + 1)
              : asset.path;
            if (capturePrimary && saved.bytes) {
              primaryImageSample = {
                bytes: saved.bytes,
                contentType: saved.contentType ?? "image/jpeg",
                path: `${folderRelativeName}/${savedRelativePath}`,
              };
            }
            recordedMedia[assetIndex] = {
              path: savedRelativePath,
              url: asset.url,
              label: asset.label,
              kind: asset.kind,
              downloaded: true,
            };
            completedFiles += 1;
            if (saved.cleaned) cleanedImages += 1;
          } catch (cause) {
            if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
              throw createAbortError();
            }
            recordFailure(
              `${summary.title} · ${asset.label}: ${cause instanceof Error ? cause.message : "Download failed."}`,
            );
            recordedMedia[assetIndex] = {
              path: asset.path,
              url: asset.url,
              label: asset.label,
              kind: asset.kind,
              downloaded: false,
            };
            skippedFiles += 1;
          } finally {
            processedAssets += 1;
            onProgress({
              product: productIndex + 1,
              productCount: uniqueProducts.length,
              asset: processedAssets,
              assetCount: assets.length,
              phase: "media",
              filesDownloaded: completedFiles,
              filesTotal,
              filesSkipped: skippedFiles,
              bytesDownloaded,
              label:
                clean.stripImageMetadata && asset.kind === "image"
                  ? `${summary.title} · Cleaned ${asset.label}`
                  : `${summary.title} · ${asset.label}`,
            });
          }
        },
        signal,
      );

      const downloadedImagePaths = recordedMedia
        .filter((item): item is NonNullable<typeof item> =>
          Boolean(item?.downloaded && item.kind === "image"),
        )
        .map((item) => item.path);

      if (includeSeoKit) {
        seoRecords.push(
          buildProductSeoRecord({
            rawTitle: detail.title,
            rawProductType: detail.type ?? detail.product_type ?? summary.product_type ?? null,
            sourceVendor,
            storeOrigin: origin,
            priceCents: detail.price ?? null,
            folder: folderRelativeName,
            seoHandle,
            imagePaths: downloadedImagePaths,
            brand: { brandName, brandDomain },
          }),
        );
      }

      if (includeAdGrowthKit) {
        const cleanType = detail.type ?? detail.product_type ?? summary.product_type ?? null;
        const attributes = detectJewelryAttributes(cleanSeoTitle, cleanType, detail.description);
        const creativeSubline = formatCreativeSubline(attributes);
        let metaFeedRelPath = "";
        let storyRelPath = "";
        let pinterestRelPath = "";

        if (primaryImageSample !== null) {
          const sample: { bytes: Uint8Array; contentType: string; path: string } =
            primaryImageSample;
          const creativeBase = filenameMode === "neutral" ? "creative" : seoFilePrefix;

          const feedCard = await renderLuxuryAdCreative(sample.bytes, sample.contentType, {
            variant: "meta-feed-4x5",
            brandName,
            brandDomain,
            productTitle: cleanSeoTitle,
            subline: creativeSubline,
            outputFormat: imageTransform?.outputFormat,
          });
          throwIfAborted(signal);
          if (feedCard) {
            const ext = extensionFor("", feedCard.mimeType);
            const rel = `ad-creatives/${creativeBase}-meta-feed-4x5.${ext}`;
            await writeZipTextOrBytes(writer, `${productFolder}/${rel}`, feedCard.bytes);
            metaFeedRelPath = `${folderRelativeName}/${rel}`;
            adCreativesCreated += 1;
          }

          const pinterestCard = await renderLuxuryAdCreative(sample.bytes, sample.contentType, {
            variant: "pinterest-2x3",
            brandName,
            brandDomain,
            productTitle: cleanSeoTitle,
            subline: creativeSubline,
            outputFormat: imageTransform?.outputFormat,
          });
          throwIfAborted(signal);
          if (pinterestCard) {
            const ext = extensionFor("", pinterestCard.mimeType);
            const rel = `ad-creatives/${creativeBase}-pinterest-2x3.${ext}`;
            await writeZipTextOrBytes(writer, `${productFolder}/${rel}`, pinterestCard.bytes);
            pinterestRelPath = `${folderRelativeName}/${rel}`;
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
          throwIfAborted(signal);
          if (storyCard) {
            const ext = extensionFor("", storyCard.mimeType);
            const rel = `ad-creatives/${creativeBase}-story-9x16.${ext}`;
            await writeZipTextOrBytes(writer, `${productFolder}/${rel}`, storyCard.bytes);
            storyRelPath = `${folderRelativeName}/${rel}`;
            adCreativesCreated += 1;
          }
        }

        const primaryCleanImage = downloadedImagePaths[0]
          ? `${folderRelativeName}/${downloadedImagePaths[0]}`
          : "";
        adKitRecords.push(
          buildProductAdKitRecord({
            rawTitle: detail.title,
            rawProductType: cleanType,
            rawDescription: detail.description ?? null,
            sourceVendor,
            storeOrigin: origin,
            folder: folderRelativeName,
            seoHandle,
            primaryImageFile: primaryCleanImage,
            metaFeedCreative: metaFeedRelPath || primaryCleanImage,
            storyCreative: storyRelPath || primaryCleanImage,
            pinterestCreative: pinterestRelPath || metaFeedRelPath || primaryCleanImage,
            brand: { brandName, brandDomain },
          }),
        );
      }

      if (!clean.removeSourceFootprint) {
        const productRecord = {
          id: detail.id,
          title: detail.title,
          handle: detail.handle,
          vendor: sourceVendor,
          productType: detail.type ?? detail.product_type ?? summary.product_type ?? null,
          description: detail.description ?? "",
          priceCents: detail.price ?? null,
          source: `${origin}/products/${detail.handle}`,
          media: recordedMedia.filter(Boolean),
        };
        await writeZipTextOrBytes(
          writer,
          `${productFolder}/product.json`,
          JSON.stringify(productRecord, null, 2),
        );
      }

      if (assets.length === 0) {
        skippedFiles += 1;
        recordFailure(`${summary.title}: no downloadable images or videos were found.`);
      }
    } catch (cause) {
      if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
        throw createAbortError();
      }
      skippedFiles += 1;
      recordFailure(
        `${summary.title}: ${cause instanceof Error ? cause.message : "Product could not be exported."}`,
      );
    }
  }

  throwIfAborted(signal);
  const cover = collection.image?.src;
  let coverFile: string | null = null;
  if (cover) {
    onProgress({
      product: uniqueProducts.length,
      productCount: uniqueProducts.length,
      asset: 0,
      assetCount: 1,
      label: "Downloading collection cover",
      phase: "media",
      filesDownloaded: completedFiles,
      filesTotal,
      filesSkipped: skippedFiles,
      bytesDownloaded,
    });
    try {
      const coverTarget =
        filenameMode === "seo"
          ? `${collectionFolder}/${brandSlug}-collection-cover.jpg`
          : filenameMode === "neutral"
            ? `${collectionFolder}/cover.jpg`
            : `${collectionFolder}/collection-cover.jpg`;
      const savedCover = await addRemoteFile(
        writer,
        getHighResolutionImageUrl(cover, origin),
        coverTarget,
        {
          kind: "image",
          stripImageMetadata: clean.stripImageMetadata,
          imageTransform,
          neutralizeDate: clean.removeSourceFootprint,
          signal,
          onBytesReceived: (byteCount) => {
            bytesDownloaded += byteCount;
            const now = Date.now();
            if (now - lastByteProgressAt < 120) return;
            lastByteProgressAt = now;
            onProgress({
              product: uniqueProducts.length,
              productCount: uniqueProducts.length,
              asset: 0,
              assetCount: 1,
              label: "Downloading collection cover",
              phase: "media",
              filesDownloaded: completedFiles,
              filesTotal,
              filesSkipped: skippedFiles,
              bytesDownloaded,
            });
          },
        },
      );
      coverFile = savedCover.path.slice(collectionFolder.length + 1);
      completedFiles += 1;
      if (savedCover.cleaned) cleanedImages += 1;
    } catch (cause) {
      if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
        throw createAbortError();
      }
      skippedFiles += 1;
      recordFailure(
        `Collection cover: ${cause instanceof Error ? cause.message : "Download failed."}`,
      );
    }
  }

  if (includeSeoKit && seoRecords.length > 0) {
    const brandConfig = { brandName, brandDomain };
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/seo-kit/seo-import.csv`,
      buildSeoKitCsv(seoRecords),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/seo-kit/image-sitemap.xml`,
      buildImageSitemapXml(seoRecords, brandConfig),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/seo-kit/google-merchant-feed.tsv`,
      buildGoogleMerchantFeedTsv(seoRecords, brandConfig),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/seo-kit/indexnow-payload.json`,
      buildIndexNowPayload(seoRecords, brandConfig),
    );
    const headSnippetsHtml = seoRecords
      .map((record) => `<!-- ${record.title} -->\n${buildShopifyHeadSnippet(record, brandConfig)}`)
      .join("\n\n");
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/seo-kit/shopify-head-snippets.html`,
      headSnippetsHtml,
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/seo-kit/product-schemas.json`,
      JSON.stringify(
        seoRecords.map((record) => ({
          folder: record.folder,
          handle: record.handle,
          title: record.title,
          metaTitle: record.metaTitle,
          metaDescription: record.metaDescription,
          targetUrl: record.targetUrl,
          images: record.images,
          jsonLd: record.jsonLd,
        })),
        null,
        2,
      ),
    );
  }

  if (includeAdGrowthKit && adKitRecords.length > 0) {
    const brandConfig = { brandName, brandDomain };
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/ad-growth-kit/START-HERE-AD-PLAYBOOK.md`,
      buildAdLaunchPlaybook(brandConfig, adKitRecords.length),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/ad-growth-kit/meta-instagram-ads.csv`,
      buildMetaAdsCsv(adKitRecords),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/ad-growth-kit/viral-reels-pinterest-kit.csv`,
      buildViralSocialCsv(adKitRecords),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/ad-growth-kit/google-ads-keywords.csv`,
      buildGoogleAdsCsv(adKitRecords),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/ad-growth-kit/google-ads-negative-keywords.txt`,
      buildNegativeKeywordsText(),
    );
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/ad-growth-kit/whatsapp-vip-concierge-scripts.txt`,
      buildWhatsappConciergeScripts(brandConfig),
    );
  }

  if (!clean.removeSourceFootprint) {
    await writeZipTextOrBytes(
      writer,
      `${collectionFolder}/manifest.json`,
      JSON.stringify(
        {
          collection: { title: collection.title, handle: collection.handle },
          store: origin,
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

  throwIfAborted(signal);
  let finalBlob = new Blob([]);
  let finalParts: ChunkedZipPart[] | undefined;
  let finalPartCount: number | undefined;
  if (!sharedTarget) {
    onProgress({
      product: uniqueProducts.length,
      productCount: uniqueProducts.length,
      asset: 0,
      assetCount: 100,
      label: "Creating ZIP archive",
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
  throwIfAborted(signal);

  const multiPartMeta =
    finalParts && finalPartCount !== undefined && finalPartCount > 1
      ? { parts: finalParts, partCount: finalPartCount }
      : {};

  const result: ExportResult =
    clean.stripImageMetadata || includeSeoKit || includeAdGrowthKit
      ? {
          files: completedFiles,
          skipped: skippedFiles,
          products: uniqueProducts.length,
          ...(failures.length > 0 ? { failures } : {}),
          ...(clean.stripImageMetadata ? { cleanedImages } : {}),
          ...(includeSeoKit ? { seoKitIncluded: seoRecords.length > 0 } : {}),
          ...(includeAdGrowthKit
            ? { adKitIncluded: adKitRecords.length > 0, adCreativesCreated }
            : {}),
          ...multiPartMeta,
        }
      : {
          files: completedFiles,
          skipped: skippedFiles,
          products: uniqueProducts.length,
          ...(failures.length > 0 ? { failures } : {}),
          ...multiPartMeta,
        };

  return { blob: finalBlob, result };
}

export async function createCollectionsArchive(
  store: string,
  selections: CollectionProductSelection[],
  onProgressRaw: (progress: ExportProgress) => void,
  signal?: AbortSignal,
  cleanOptions?: Partial<ArchiveCleanOptions>,
): Promise<{ blob: Blob; result: ExportResult }> {
  const onProgress = (update: ExportProgress) => onProgressRaw(withComputedProgress(update));
  const uniqueSelections = selections
    .map((selection) => {
      const seen = new Set<string>();
      return {
        collection: selection.collection,
        products: selection.products.filter((product) => {
          if (seen.has(product.handle)) return false;
          seen.add(product.handle);
          return true;
        }),
      };
    })
    .filter((selection) => selection.products.length > 0);

  if (uniqueSelections.length === 0) {
    throw new Error("Choose at least one product to download.");
  }

  const firstHandle = uniqueSelections[0]?.collection.handle ?? "selected-collections";
  const baseArchiveName = getArchiveDownloadFilename(
    uniqueSelections.length > 1 ? "selected-collections" : firstHandle,
    cleanOptions,
  );
  const totalProducts = uniqueSelections.reduce((total, item) => total + item.products.length, 0);
  const folderWidth = String(uniqueSelections.length).length;
  let completedProducts = 0;
  let completedFiles = 0;
  let completedSkipped = 0;
  let completedBytes = 0;
  let completedFilesTotal = 0;
  let cleanedImages = 0;
  let hasCleanedImageCount = false;
  let seoKitIncluded = false;
  let adKitIncluded = false;
  let adCreativesCreated = 0;
  const failures: string[] = [];

  const combinedWriter = new ChunkedZipWriter({
    baseZipName: baseArchiveName,
    maxPartBytes: cleanOptions?.maxPartBytes,
    neutralizeTimestamps: cleanOptions?.removeSourceFootprint,
    emptyComment: cleanOptions?.removeSourceFootprint,
    onPartReady: cleanOptions?.onPartReady,
    onArchiveProgress: (pct) => {
      onProgress({
        product: totalProducts,
        productCount: totalProducts,
        asset: pct,
        assetCount: 100,
        label: "Combining collection folders",
        phase: "archive",
        filesDownloaded: completedFiles,
        filesTotal: completedFilesTotal,
        filesSkipped: completedSkipped,
        bytesDownloaded: completedBytes,
        archivePercent: pct,
      });
    },
  });

  for (const [selectionIndex, selection] of uniqueSelections.entries()) {
    throwIfAborted(signal);
    let localFilesTotal = 0;
    let localBytesDownloaded = 0;
    const customRoot = cleanOptions?.customFolderName?.trim()
      ? sanitizeDownloadFolderName(cleanOptions.customFolderName, "studio-export")
      : null;
    const collectionSubfolder = cleanOptions?.removeSourceFootprint
      ? `collection-${String(selectionIndex + 1).padStart(folderWidth, "0")}`
      : safeAssetName(selection.collection.handle);
    const targetPrefix = customRoot
      ? uniqueSelections.length === 1
        ? customRoot
        : `${customRoot}/${collectionSubfolder}`
      : collectionSubfolder;

    const { result } = await createProductsArchive(
      store,
      selection.collection,
      selection.products,
      (update) => {
        localFilesTotal = update.filesTotal ?? localFilesTotal;
        localBytesDownloaded = Math.max(localBytesDownloaded, update.bytesDownloaded ?? 0);
        onProgress({
          product: Math.min(totalProducts, completedProducts + update.product),
          productCount: totalProducts,
          asset: update.asset,
          assetCount: update.assetCount,
          label: `${selection.collection.title} · ${update.label}`,
          ...(update.phase ? { phase: update.phase } : {}),
          filesDownloaded: completedFiles + (update.filesDownloaded ?? 0),
          filesTotal: completedFilesTotal + (update.filesTotal ?? localFilesTotal),
          filesSkipped: completedSkipped + (update.filesSkipped ?? 0),
          bytesDownloaded: completedBytes + localBytesDownloaded,
        });
      },
      signal,
      cleanOptions,
      { writer: combinedWriter, collectionFolderOverride: targetPrefix },
    );

    completedProducts += result.products;
    completedFiles += result.files;
    completedSkipped += result.skipped;
    completedBytes += localBytesDownloaded;
    completedFilesTotal += localFilesTotal;
    cleanedImages += result.cleanedImages ?? 0;
    hasCleanedImageCount ||= result.cleanedImages !== undefined;
    seoKitIncluded ||= Boolean(result.seoKitIncluded);
    adKitIncluded ||= Boolean(result.adKitIncluded);
    adCreativesCreated += result.adCreativesCreated ?? 0;
    for (const failure of result.failures ?? []) {
      if (failures.length >= 10) break;
      failures.push(failure);
    }
  }

  throwIfAborted(signal);
  onProgress({
    product: totalProducts,
    productCount: totalProducts,
    asset: 0,
    assetCount: 100,
    label: "Combining collection folders",
    phase: "archive",
    filesDownloaded: completedFiles,
    filesTotal: completedFilesTotal,
    filesSkipped: completedSkipped,
    bytesDownloaded: completedBytes,
    archivePercent: 90,
  });
  const finalized = await combinedWriter.finalize();

  const result: ExportResult = {
    files: completedFiles,
    skipped: completedSkipped,
    products: completedProducts,
    parts: finalized.parts,
    partCount: finalized.partCount,
    ...(failures.length > 0 ? { failures } : {}),
    ...(hasCleanedImageCount ? { cleanedImages } : {}),
    ...(cleanOptions?.includeSeoKit ? { seoKitIncluded } : {}),
    ...(cleanOptions?.includeAdGrowthKit ? { adKitIncluded, adCreativesCreated } : {}),
  };
  return { blob: finalized.firstBlob, result };
}

export function downloadArchive(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
