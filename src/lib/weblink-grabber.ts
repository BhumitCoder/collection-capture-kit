import { ChunkedZipWriter, type ChunkedZipPart } from "@/lib/chunked-zip";
import {
  injectCleanBrandOwnership,
  sanitizeImageBytes,
  type CleanBrandOwnership,
  type ImageTransformOptions,
} from "@/lib/image-forensics";
import { normalizeBrandDomain, normalizeBrandName, slugifySeo } from "@/lib/seo-kit";
import {
  createCurrentZipDate,
  extensionFor,
  fetchMediaBytes,
  replacePathExtension,
  resolveFilenameMode,
  sanitizeDownloadFolderName,
  withComputedProgress,
  type ArchiveCleanOptions,
  type ExportProgress,
  type ExportResult,
} from "@/lib/shopify-storefront";
import { stripVideoContainerMetadata } from "@/lib/video-forensics";

export type WeblinkAsset = {
  id: string;
  url: string;
  kind: "image" | "video";
  label: string;
  filename: string;
  sourceTag: string;
};

export type WeblinkScanResult = {
  kind: "direct" | "webpage";
  sourceUrl: string;
  pageTitle: string;
  assets: WeblinkAsset[];
};

const VIDEO_EXT_PATTERN = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)(?:[?#]|$)/i;
const IMAGE_EXT_PATTERN = /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp|tiff?)(?:[?#]|$)/i;
const IGNORED_EXT_PATTERN = /\.(svg|ico|css|js|mjs|woff2?|ttf|eot|json|xml|pdf)(?:[?#]|$)/i;
const TRACKING_URL_PATTERN =
  /(?:doubleclick|google-analytics|googletagmanager|facebook\.com\/tr|pixel\.(?:gif|png)|spacer\.(?:gif|png)|1x1\.(?:gif|png))/i;

const DOWNLOAD_CONCURRENCY = 4;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

function normalizeCandidateUrl(raw: string, baseUrl: URL): string | null {
  const cleaned = decodeHtmlEntities(raw)
    .trim()
    .replace(/^['"]|['"]$/g, "");
  if (!cleaned || cleaned.startsWith("data:") || cleaned.startsWith("blob:")) return null;
  if (cleaned.startsWith("javascript:") || cleaned.startsWith("mailto:")) return null;

  let resolved: URL;
  try {
    resolved = new URL(cleaned.startsWith("//") ? `https:${cleaned}` : cleaned, baseUrl);
  } catch {
    return null;
  }
  if (resolved.protocol !== "https:") return null;
  resolved.hash = "";
  const finalStr = resolved.toString();
  if (TRACKING_URL_PATTERN.test(finalStr)) return null;
  if (IGNORED_EXT_PATTERN.test(resolved.pathname)) return null;
  return finalStr;
}

function pickBestSrcsetCandidate(srcset: string): string | null {
  const candidates = srcset
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const tokens = part.split(/\s+/);
      const url = tokens[0] ?? "";
      const descriptor = tokens[1] ?? "";
      const widthMatch = descriptor.match(/^(\d+)w$/i);
      const densityMatch = descriptor.match(/^(\d+(?:\.\d+)?)x$/i);
      const weight = widthMatch?.[1]
        ? Number.parseInt(widthMatch[1], 10)
        : densityMatch?.[1]
          ? Math.round(Number.parseFloat(densityMatch[1]) * 1000)
          : 1;
      return { url, weight };
    })
    .filter((item) => Boolean(item.url));

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.weight - a.weight);
  return candidates[0]?.url ?? null;
}

function filenameFromMediaUrl(rawUrl: string, kind: "image" | "video", index: number): string {
  try {
    const parsed = new URL(rawUrl);
    const tail = parsed.pathname.split("/").filter(Boolean).pop() ?? "";
    const cleanTail = decodeURIComponent(tail).replace(/[\\/:*?"<>|]+/g, "-");
    if (cleanTail && (IMAGE_EXT_PATTERN.test(cleanTail) || VIDEO_EXT_PATTERN.test(cleanTail))) {
      return cleanTail;
    }
    const base = cleanTail
      ? slugifySeo(cleanTail, 36)
      : `${kind}-${String(index + 1).padStart(2, "0")}`;
    return `${base}.${kind === "video" ? "mp4" : "jpg"}`;
  } catch {
    return `${kind}-${String(index + 1).padStart(2, "0")}.${kind === "video" ? "mp4" : "jpg"}`;
  }
}

function readAttr(tag: string, attrName: string): string | null {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = tag.match(regex);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function collectJsonLdMedia(
  node: unknown,
  add: (url: string, kindHint?: "image" | "video", tag?: string) => void,
): void {
  if (!node) return;
  if (typeof node === "string") {
    if (VIDEO_EXT_PATTERN.test(node)) add(node, "video", "JSON-LD Video");
    else if (IMAGE_EXT_PATTERN.test(node) || /^https:\/\//i.test(node))
      add(node, "image", "JSON-LD Image");
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdMedia(item, add);
    return;
  }
  if (typeof node === "object") {
    const record = node as Record<string, unknown>;
    const typeStr = String(record["@type"] ?? "").toLowerCase();
    if (typeof record["contentUrl"] === "string") {
      add(record["contentUrl"], typeStr.includes("video") ? "video" : undefined, "JSON-LD Media");
    }
    if (typeof record["thumbnailUrl"] === "string") {
      add(record["thumbnailUrl"], "image", "JSON-LD Thumbnail");
    }
    if (record["image"] !== undefined) {
      collectJsonLdMedia(record["image"], add);
    }
    if (record["video"] !== undefined) {
      collectJsonLdMedia(record["video"], (u) => add(u, "video", "JSON-LD Video"));
    }
    if (
      record["url"] !== undefined &&
      (typeStr.includes("imageobject") || typeStr.includes("videoobject"))
    ) {
      if (typeof record["url"] === "string") {
        add(record["url"], typeStr.includes("video") ? "video" : "image", "JSON-LD Media");
      }
    }
    for (const [key, value] of Object.entries(record)) {
      if (key === "@graph" || key === "mainEntity" || key === "hasPart" || key === "offers") {
        collectJsonLdMedia(value, add);
      }
    }
  }
}

export function extractMediaFromHtml(
  html: string,
  pageUrl: string,
): {
  pageTitle: string;
  assets: WeblinkAsset[];
} {
  const baseUrl = new URL(pageUrl);
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim()
    : "";
  const pageTitle = rawTitle || baseUrl.hostname.replace(/^www\./, "");

  const seen = new Map<string, { url: string; kind: "image" | "video"; sourceTag: string }>();

  const registerUrl = (
    rawCandidate: string,
    kindHint?: "image" | "video",
    sourceTag = "Page Media",
  ) => {
    const normalized = normalizeCandidateUrl(rawCandidate, baseUrl);
    if (!normalized) return;
    const detectedKind: "image" | "video" =
      kindHint ?? (VIDEO_EXT_PATTERN.test(normalized) ? "video" : "image");
    const existing = seen.get(normalized);
    if (!existing) {
      seen.set(normalized, { url: normalized, kind: detectedKind, sourceTag });
    } else if (detectedKind === "video" && existing.kind !== "video") {
      seen.set(normalized, { url: normalized, kind: "video", sourceTag });
    }
  };

  // 1. Meta OpenGraph & Twitter tags
  const metaRegex = /<meta\b[^>]*>/gi;
  for (const match of html.matchAll(metaRegex)) {
    const tag = match[0];
    const prop = (readAttr(tag, "property") ?? readAttr(tag, "name") ?? "").toLowerCase();
    const content = readAttr(tag, "content");
    if (!content) continue;
    if (
      prop === "og:video" ||
      prop === "og:video:url" ||
      prop === "og:video:secure_url" ||
      prop === "twitter:player:stream"
    ) {
      registerUrl(content, "video", "OpenGraph Video");
    } else if (
      prop === "og:image" ||
      prop === "og:image:url" ||
      prop === "og:image:secure_url" ||
      prop === "twitter:image" ||
      prop === "twitter:image:src"
    ) {
      registerUrl(content, "image", "OpenGraph Image");
    }
  }

  // 2. Video & source tags
  const videoRegex = /<video\b[^>]*>/gi;
  for (const match of html.matchAll(videoRegex)) {
    const tag = match[0];
    const src = readAttr(tag, "src") ?? readAttr(tag, "data-src");
    if (src) registerUrl(src, "video", "HTML5 Video");
    const poster = readAttr(tag, "poster");
    if (poster) registerUrl(poster, "image", "Video Poster");
  }

  const sourceRegex = /<source\b[^>]*>/gi;
  for (const match of html.matchAll(sourceRegex)) {
    const tag = match[0];
    const typeAttr = (readAttr(tag, "type") ?? "").toLowerCase();
    const src = readAttr(tag, "src") ?? readAttr(tag, "data-src");
    const srcset = readAttr(tag, "srcset") ?? readAttr(tag, "data-srcset");
    if (src) {
      registerUrl(
        src,
        typeAttr.startsWith("video/") || VIDEO_EXT_PATTERN.test(src) ? "video" : "image",
        typeAttr.startsWith("video/") ? "Video Source" : "Picture Source",
      );
    }
    if (srcset) {
      const best = pickBestSrcsetCandidate(srcset);
      if (best) registerUrl(best, "image", "Responsive Image");
    }
  }

  // 3. Img tags (src, lazy attributes, srcset)
  const imgRegex = /<img\b[^>]*>/gi;
  for (const match of html.matchAll(imgRegex)) {
    const tag = match[0];
    const widthAttr = Number.parseInt(readAttr(tag, "width") ?? "", 10);
    const heightAttr = Number.parseInt(readAttr(tag, "height") ?? "", 10);
    if ((widthAttr > 0 && widthAttr <= 2) || (heightAttr > 0 && heightAttr <= 2)) continue;

    const srcset = readAttr(tag, "srcset") ?? readAttr(tag, "data-srcset");
    const bestFromSet = srcset ? pickBestSrcsetCandidate(srcset) : null;
    const directSrc =
      readAttr(tag, "data-original") ??
      readAttr(tag, "data-lazy-src") ??
      readAttr(tag, "data-src") ??
      readAttr(tag, "src");

    if (bestFromSet) registerUrl(bestFromSet, "image", "Page Image");
    if (directSrc) registerUrl(directSrc, "image", "Page Image");
  }

  // 4. JSON-LD blocks
  const jsonLdRegex =
    /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(jsonLdRegex)) {
    const rawJson = match[1]?.trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      collectJsonLdMedia(parsed, registerUrl);
    } catch {
      // Ignore malformed JSON-LD blocks on third-party sites.
    }
  }

  const assets: WeblinkAsset[] = Array.from(seen.values())
    .slice(0, 250)
    .map((item, index) => {
      const filename = filenameFromMediaUrl(item.url, item.kind, index);
      return {
        id: `${item.kind}-${index + 1}-${slugifySeo(filename, 24)}`,
        url: item.url,
        kind: item.kind,
        filename,
        label: `${item.kind === "video" ? "Video" : "Image"} ${index + 1} · ${item.sourceTag}`,
        sourceTag: item.sourceTag,
      };
    });

  return { pageTitle, assets };
}

export async function scanWeblinkUrl(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<WeblinkScanResult> {
  const trimmed = rawUrl.trim();
  const normalized = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  const response = await fetch(`/api/weblink?url=${encodeURIComponent(normalized)}`, {
    headers: { Accept: "application/json" },
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    let message = `Could not scan this link (HTTP ${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error.trim()) {
        message = payload.error;
      }
    } catch {
      // Keep status message
    }
    throw new Error(message);
  }

  return (await response.json()) as WeblinkScanResult;
}

export async function createWeblinkArchive(
  scan: WeblinkScanResult,
  selectedAssets: WeblinkAsset[],
  onProgressRaw: (progress: ExportProgress) => void,
  signal?: AbortSignal,
  cleanOptions?: Partial<ArchiveCleanOptions>,
): Promise<{
  blob: Blob;
  parts: ChunkedZipPart[];
  partCount: number;
  result: ExportResult;
  folderName: string;
}> {
  const onProgress = (update: ExportProgress) => onProgressRaw(withComputedProgress(update));
  if (selectedAssets.length === 0) {
    throw new Error("Select at least one image or video to download.");
  }

  const filenameMode = resolveFilenameMode(cleanOptions);
  const brandName = normalizeBrandName(cleanOptions?.brandName ?? "");
  const fallbackFolder = slugifySeo(scan.pageTitle || "weblink-media", 36);
  const folderName = sanitizeDownloadFolderName(
    cleanOptions?.customFolderName?.trim() || fallbackFolder,
    "weblink-media",
  );
  const neutralizeDate = Boolean(cleanOptions?.removeSourceFootprint);
  let filesDownloaded = 0;
  let filesSkipped = 0;
  let cleanedImages = 0;
  let bytesDownloaded = 0;
  const total = selectedAssets.length;

  const writer = new ChunkedZipWriter({
    baseZipName: folderName,
    maxPartBytes: cleanOptions?.maxPartBytes,
    neutralizeTimestamps: neutralizeDate,
    emptyComment: neutralizeDate,
    onPartReady: cleanOptions?.onPartReady,
    onArchiveProgress: (pct, partNum) => {
      onProgress({
        product: 1,
        productCount: 1,
        asset: pct,
        assetCount: 100,
        label: `Packing ${folderName} (Part ${partNum})`,
        phase: "archive",
        filesDownloaded,
        filesTotal: total,
        filesSkipped,
        bytesDownloaded,
        archivePercent: pct,
      });
    },
  });
  const effectivePrefix = cleanOptions?.imageNamePrefix?.trim()
    ? slugifySeo(cleanOptions.imageNamePrefix.trim(), 32)
    : filenameMode === "seo"
      ? slugifySeo(brandName, 28)
      : "";
  const imageTransform: ImageTransformOptions | undefined =
    cleanOptions?.outputFormat || cleanOptions?.maxDimension || cleanOptions?.frameMode
      ? {
          outputFormat: cleanOptions.outputFormat ?? "original",
          maxDimension: cleanOptions.maxDimension ?? 0,
          frameMode: cleanOptions.frameMode ?? "original",
        }
      : undefined;
  const brandDomain = normalizeBrandDomain(cleanOptions?.brandDomain ?? "");
  const brandOwnership: CleanBrandOwnership | undefined = cleanOptions?.injectBrandOwnership
    ? {
        title: scan.pageTitle,
        description: `${scan.pageTitle} · ${brandName}`,
        brandName,
        copyright: `Copyright ${new Date().getUTCFullYear()} ${brandName}`,
        url: `https://${brandDomain}`,
      }
    : undefined;

  const failures: string[] = [];
  const usedNames = new Set<string>();

  let cursor = 0;

  onProgress({
    product: 1,
    productCount: 1,
    asset: 0,
    assetCount: total,
    label: `Downloading to ${folderName}/`,
    phase: "media",
    filesDownloaded: 0,
    filesTotal: total,
    filesSkipped: 0,
    bytesDownloaded: 0,
  });

  const workers = Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, total) }, async () => {
    while (cursor < total) {
      if (signal?.aborted) {
        const err = new Error("Export cancelled.");
        err.name = "AbortError";
        throw err;
      }
      const index = cursor;
      cursor += 1;
      const asset = selectedAssets[index];
      if (!asset) continue;

      try {
        const { bytes, contentType } = await fetchMediaBytes(asset.url, signal, (chunkBytes) => {
          bytesDownloaded += chunkBytes;
        });

        let finalBytes: Uint8Array = bytes;
        let finalContentType = contentType;
        const hasTransform =
          imageTransform &&
          ((imageTransform.outputFormat && imageTransform.outputFormat !== "original") ||
            (imageTransform.maxDimension && imageTransform.maxDimension > 0) ||
            (imageTransform.frameMode && imageTransform.frameMode !== "original"));

        if (asset.kind === "image" && (cleanOptions?.stripImageMetadata || hasTransform)) {
          const sanitized = await sanitizeImageBytes(bytes, contentType, imageTransform);
          finalBytes = brandOwnership
            ? injectCleanBrandOwnership(sanitized.bytes, sanitized.mimeType, brandOwnership)
            : sanitized.bytes;
          finalContentType = sanitized.mimeType;
          cleanedImages += 1;
        } else if (asset.kind === "video" && cleanOptions?.stripImageMetadata) {
          finalBytes = stripVideoContainerMetadata(bytes, contentType);
          cleanedImages += 1;
        }

        const seq = String(index + 1).padStart(2, "0");
        const baseName = effectivePrefix
          ? `${effectivePrefix}-${seq}`
          : filenameMode === "neutral"
            ? `${asset.kind}-${seq}`
            : asset.filename;
        const folderSubdir = asset.kind === "video" ? "videos" : "images";
        const ext = extensionFor(asset.url, finalContentType);
        let targetRel = `${folderSubdir}/${replacePathExtension(baseName, ext)}`;
        let dupCount = 2;
        while (usedNames.has(targetRel)) {
          targetRel = replacePathExtension(`${folderSubdir}/${baseName}-${dupCount}`, ext);
          dupCount += 1;
        }
        usedNames.add(targetRel);

        await writer.addFile(`${folderName}/${targetRel}`, finalBytes);
        filesDownloaded += 1;
      } catch (cause) {
        if (signal?.aborted || (cause instanceof Error && cause.name === "AbortError")) {
          const err = new Error("Export cancelled.");
          err.name = "AbortError";
          throw err;
        }
        filesSkipped += 1;
        if (failures.length < 10) {
          failures.push(
            `${asset.filename}: ${cause instanceof Error ? cause.message : "Download failed."}`,
          );
        }
      }

      onProgress({
        product: 1,
        productCount: 1,
        asset: filesDownloaded + filesSkipped,
        assetCount: total,
        label: `Downloaded ${filesDownloaded}/${total} to ${folderName}/`,
        phase: "media",
        filesDownloaded,
        filesTotal: total,
        filesSkipped,
        bytesDownloaded,
      });
    }
  });

  await Promise.all(workers);

  onProgress({
    product: 1,
    productCount: 1,
    asset: 0,
    assetCount: 100,
    label: `Finalizing ${folderName}.zip`,
    phase: "archive",
    filesDownloaded,
    filesTotal: total,
    filesSkipped,
    bytesDownloaded,
    archivePercent: 0,
  });

  const finalized = await writer.finalize();

  return {
    blob: finalized.firstBlob,
    parts: finalized.parts,
    partCount: finalized.partCount,
    folderName,
    result: {
      files: filesDownloaded,
      skipped: filesSkipped,
      products: 1,
      cleanedImages,
      parts: finalized.parts,
      partCount: finalized.partCount,
      ...(failures.length > 0 ? { failures } : {}),
    },
  };
}
