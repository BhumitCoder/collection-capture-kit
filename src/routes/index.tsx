import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCheck,
  Database,
  Eye,
  Flame,
  Gem,
  Globe,
  Image as ImageIcon,
  LoaderCircle,
  LockKeyhole,
  ScanSearch,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Video,
  X,
} from "lucide-react";

import { AppShell } from "@/components/app-shell";
import { FolderNameModal, type FolderNameConfirmPayload } from "@/components/folder-name-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  clearExportJobs,
  loadExportJobs,
  recordExportJob,
  subscribeExportJobs,
  type ExportJobRecord,
} from "@/lib/export-jobs";
import {
  pickLocalParentDirectory,
  saveZipArchiveToDirectory,
  type LocalDirectoryHandle,
} from "@/lib/folder-download";
import type { ImageFrameMode, ImageOutputFormat } from "@/lib/image-forensics";
import { slugifySeo } from "@/lib/seo-kit";
import {
  createCollectionsArchive,
  createProductsArchive,
  DEFAULT_SEO_CLEAN_OPTIONS,
  DEFAULT_STORE_URL,
  downloadArchive,
  fetchCollectionProducts,
  fetchCollections,
  fetchProductDetail,
  FULL_CLEAN_OPTIONS,
  getArchiveDownloadFilename,
  getHighResolutionImageUrl,
  getProductAssets,
  getStoreOrigin,
  NO_CLEAN_OPTIONS,
  parseStoreLinkTarget,
  resolveFilenameMode,
  sanitizeDownloadFolderName,
  SHOPIFY_PAGE_SIZE,
  type ArchiveCleanOptions,
  type ArchiveFilenameMode,
  type CollectionProductSelection,
  type ExportProgress,
  type ExportResult,
  type ShopifyCollection,
  type ShopifyProductDetail,
  type ShopifyProductSummary,
} from "@/lib/shopify-storefront";
import {
  createWeblinkArchive,
  scanWeblinkUrl,
  type WeblinkAsset,
  type WeblinkScanResult,
} from "@/lib/weblink-grabber";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Studio Vault | Shopify Collection Media Exporter" },
      {
        name: "description",
        content:
          "Browse Shopify collections and download full-quality product photos and available HD videos in organized folders.",
      },
      { property: "og:title", content: "Studio Vault | Shopify Collection Media Exporter" },
      {
        property: "og:description",
        content: "Browse Shopify collections and export product media in organized folders.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Index,
});

function isAbortError(cause: unknown): boolean {
  return cause instanceof Error && cause.name === "AbortError";
}

const STORE_ADDRESS_STORAGE_KEY = "studio-vault-store-address";
const EXPORT_PREFS_STORAGE_KEY = "studio-vault-export-prefs";

function getInitialStoreAddress(): string {
  try {
    const savedAddress = window.localStorage.getItem(STORE_ADDRESS_STORAGE_KEY);
    return savedAddress ? getStoreOrigin(savedAddress) : DEFAULT_STORE_URL;
  } catch {
    return DEFAULT_STORE_URL;
  }
}

function persistStoreAddress(address: string): void {
  try {
    window.localStorage.setItem(STORE_ADDRESS_STORAGE_KEY, address);
  } catch {
    // Keep the catalog usable when browser storage is unavailable.
  }
}

function getInitialCleanOptions(): ArchiveCleanOptions {
  if (typeof window === "undefined") return DEFAULT_SEO_CLEAN_OPTIONS;
  try {
    const raw = window.localStorage.getItem(EXPORT_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_SEO_CLEAN_OPTIONS;
    const saved = JSON.parse(raw) as Partial<ArchiveCleanOptions>;
    return {
      ...DEFAULT_SEO_CLEAN_OPTIONS,
      ...(typeof saved.brandName === "string" ? { brandName: saved.brandName } : {}),
      ...(typeof saved.brandDomain === "string" ? { brandDomain: saved.brandDomain } : {}),
      ...(typeof saved.imageNamePrefix === "string"
        ? { imageNamePrefix: saved.imageNamePrefix }
        : {}),
    };
  } catch {
    return DEFAULT_SEO_CLEAN_OPTIONS;
  }
}

function persistCleanPrefs(options: ArchiveCleanOptions): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      EXPORT_PREFS_STORAGE_KEY,
      JSON.stringify({
        brandName: options.brandName,
        brandDomain: options.brandDomain,
        imageNamePrefix: options.imageNamePrefix,
      }),
    );
  } catch {
    // Ignore storage issues.
  }
}

function mergeUniqueProducts(
  existing: ShopifyProductSummary[],
  incoming: ShopifyProductSummary[],
): ShopifyProductSummary[] {
  const seen = new Set(existing.map((item) => item.handle));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.handle)) {
      seen.add(item.handle);
      merged.push(item);
    }
  }
  return merged;
}

function productMatchesDeepQuery(product: ShopifyProductSummary, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (
    product.title.toLowerCase().includes(q) ||
    product.handle.toLowerCase().includes(q) ||
    (product.vendor ?? "").toLowerCase().includes(q) ||
    (product.product_type ?? "").toLowerCase().includes(q)
  ) {
    return true;
  }
  if (Array.isArray(product.tags)) {
    if (product.tags.some((tag) => String(tag).toLowerCase().includes(q))) return true;
  } else if (typeof product.tags === "string" && product.tags.toLowerCase().includes(q)) {
    return true;
  }
  if (
    Array.isArray(product.variants) &&
    product.variants.some(
      (variant) =>
        (variant.sku ?? "").toLowerCase().includes(q) ||
        (variant.title ?? "").toLowerCase().includes(q),
    )
  ) {
    return true;
  }
  return false;
}

function isCleanModeActive(options: ArchiveCleanOptions): boolean {
  const filenameMode = resolveFilenameMode(options);
  return Boolean(
    options.stripImageMetadata ||
    options.removeSourceFootprint ||
    filenameMode !== "original" ||
    options.includeSeoKit ||
    options.includeAdGrowthKit ||
    (options.outputFormat && options.outputFormat !== "original") ||
    (options.maxDimension && options.maxDimension > 0) ||
    (options.frameMode && options.frameMode !== "original"),
  );
}

function formatExportNotice(
  result: ExportResult,
  options: ArchiveCleanOptions,
  scope: "selected" | "collection",
): string {
  const filenameMode = resolveFilenameMode(options);
  const folderNoun = filenameMode === "neutral" ? "item folder" : "product folder";
  const folderJoin = scope === "collection" ? "across" : "in";
  const details: string[] = [];
  if (options.stripImageMetadata && result.cleanedImages) {
    const formatNote =
      options.outputFormat && options.outputFormat !== "original"
        ? ` (${options.outputFormat.toUpperCase()}${options.maxDimension ? ` ≤${options.maxDimension}px` : ""})`
        : "";
    details.push(
      `${result.cleanedImages} image${result.cleanedImages === 1 ? "" : "s"} scrubbed A–Z${formatNote}`,
    );
  }
  if (filenameMode === "seo") {
    const activePrefix =
      options.imageNamePrefix !== undefined
        ? options.imageNamePrefix.trim() || "Product slug"
        : options.brandName?.trim() || "Brand";
    details.push(`${activePrefix} dynamic filenames`);
  } else if (filenameMode === "neutral") {
    details.push("neutral filenames");
  }
  if (options.removeSourceFootprint) details.push("zero store footprint");
  if (result.seoKitIncluded) details.push("seo-import.csv + JSON-LD");
  if (result.adKitIncluded) {
    details.push(
      result.adCreativesCreated
        ? `${result.adCreativesCreated} luxury ad cards + Ad & WhatsApp kit`
        : "Ad & WhatsApp concierge kit",
    );
  }

  const skippedSuffix = result.skipped
    ? ` · ${result.skipped} unavailable file${result.skipped === 1 ? "" : "s"} skipped`
    : "";
  const cleanSuffix = details.length > 0 ? ` · ${details.join(", ")}` : "";

  return `Downloaded ${result.files} ${details.length > 0 ? "cleaned " : "media "}file${result.files === 1 ? "" : "s"} ${folderJoin} ${result.products} ${folderNoun}${result.products === 1 ? "" : "s"}${cleanSuffix}${skippedSuffix}.`;
}

function formatProgressBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatProgressDetails(progress: ExportProgress | null): string {
  if (!progress) return "";
  const details: string[] = [];
  if (progress.productCount > 0) {
    details.push(
      `Products ${Math.min(progress.product, progress.productCount)}/${progress.productCount}${
        progress.productsPending ? ` (${progress.productsPending} pending)` : ""
      }`,
    );
  }
  if (progress.phase === "media" || progress.phase === "archive") {
    details.push(
      `Files ${progress.filesDownloaded ?? 0}/${progress.filesTotal ?? 0} (${progress.filesPending ?? 0} pending)`,
    );
  }
  if (progress.filesSkipped) {
    details.push(`${progress.filesSkipped} issue${progress.filesSkipped === 1 ? "" : "s"}`);
  }
  if (progress.bytesDownloaded) details.push(formatProgressBytes(progress.bytesDownloaded));
  return details.join(" · ");
}

type CleanExportControlProps = {
  options: ArchiveCleanOptions;
  onChange: (next: ArchiveCleanOptions) => void;
  disabled?: boolean;
};

const FORMAT_OPTIONS: Array<{ value: ImageOutputFormat; label: string }> = [
  { value: "webp", label: "WebP" },
  { value: "jpeg", label: "JPG" },
  { value: "png", label: "PNG" },
  { value: "original", label: "Original" },
];

const SIZE_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1600, label: "1600px" },
  { value: 1200, label: "1200px" },
  { value: 0, label: "Full" },
];

const FRAME_OPTIONS: Array<{ value: ImageFrameMode; label: string }> = [
  { value: "original", label: "Original" },
  { value: "square", label: "1:1 Square" },
  { value: "portrait", label: "4:5 Editorial" },
];

const FILENAME_OPTIONS: Array<{ value: ArchiveFilenameMode; label: string }> = [
  { value: "seo", label: "Dynamic Prefix" },
  { value: "neutral", label: "Neutral" },
  { value: "original", label: "Original" },
];

function CleanExportControl({ options, onChange, disabled }: CleanExportControlProps) {
  const anyEnabled = isCleanModeActive(options);
  const filenameMode = resolveFilenameMode(options);
  const outputFormat = options.outputFormat ?? "original";
  const maxDimension = options.maxDimension ?? 0;
  const frameMode = options.frameMode ?? "original";

  const activePrefixValue =
    options.imageNamePrefix !== undefined ? options.imageNamePrefix : (options.brandName ?? "");
  const prefixPreviewSlug = slugifySeo(activePrefixValue, 24);
  const sampleExt =
    outputFormat === "original" ? "jpg" : outputFormat === "jpeg" ? "jpg" : outputFormat;
  const previewFilename =
    filenameMode === "seo"
      ? prefixPreviewSlug
        ? `${prefixPreviewSlug}-emerald-ring-01.${sampleExt}`
        : `emerald-ring-01.${sampleExt}`
      : filenameMode === "neutral"
        ? `image-01.${sampleExt}`
        : `01-emerald-ring.${sampleExt}`;

  const toggleMaster = () => {
    onChange(
      anyEnabled
        ? {
            ...NO_CLEAN_OPTIONS,
            brandName: options.brandName,
            brandDomain: options.brandDomain,
            imageNamePrefix: options.imageNamePrefix,
          }
        : {
            ...DEFAULT_SEO_CLEAN_OPTIONS,
            brandName: options.brandName || DEFAULT_SEO_CLEAN_OPTIONS.brandName,
            brandDomain: options.brandDomain || DEFAULT_SEO_CLEAN_OPTIONS.brandDomain,
            imageNamePrefix: options.imageNamePrefix,
          },
    );
  };

  return (
    <div className={`clean-export-control ${anyEnabled ? "is-active" : ""}`}>
      <button
        type="button"
        role="switch"
        aria-checked={anyEnabled}
        className="clean-toggle-button"
        onClick={toggleMaster}
        disabled={disabled}
        title={
          anyEnabled
            ? "Clean A–Z + Dynamic Naming enabled — click to switch to original files"
            : "Enable Clean A–Z metadata scrub, WebP optimization & dynamic starting filename"
        }
      >
        <ShieldCheck aria-hidden="true" />
        <span>Clean A–Z</span>
        <span className="clean-state-pill">{anyEnabled ? "ON" : "OFF"}</span>
      </button>
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="clean-options-trigger"
            aria-label="Clean export options"
            title="Customize Clean A–Z & dynamic filename options"
            disabled={disabled}
          >
            <SlidersHorizontal aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" className="clean-popover">
          <div className="clean-popover-head">
            <div className="eyebrow">BROWSER-LOCAL SCRUB &amp; DYNAMIC NAMING</div>
            <h3>Clean A–Z &amp; Dynamic Export</h3>
            <p>
              Scrubs every image locally, applies your dynamic starting filename, and generates
              optional SEO &amp; Ad metadata.
            </p>
          </div>

          <div className="clean-prefix-box">
            <label htmlFor="dynamic-image-prefix">
              <span>IMAGE STARTING NAME (DYNAMIC PREFIX)</span>
              <Input
                id="dynamic-image-prefix"
                aria-label="Image starting name"
                value={activePrefixValue}
                onChange={(event) => onChange({ ...options, imageNamePrefix: event.target.value })}
                placeholder="e.g. stienhardt (clear for product name only)"
              />
            </label>
            <div className="clean-prefix-preview">
              Filename preview: <code>{previewFilename}</code>
            </div>
          </div>

          <div className="clean-brand-grid">
            <label>
              <span>BRAND NAME</span>
              <Input
                aria-label="Brand name"
                value={options.brandName ?? ""}
                onChange={(event) => onChange({ ...options, brandName: event.target.value })}
                placeholder="Studio Brand"
              />
            </label>
            <label>
              <span>BRAND DOMAIN</span>
              <Input
                aria-label="Brand domain"
                value={options.brandDomain ?? ""}
                onChange={(event) => onChange({ ...options, brandDomain: event.target.value })}
                placeholder="yourstore.com"
              />
            </label>
          </div>

          <div className="clean-option-list">
            <label className="clean-option-row">
              <input
                type="checkbox"
                checked={options.stripImageMetadata}
                onChange={() =>
                  onChange({ ...options, stripImageMetadata: !options.stripImageMetadata })
                }
              />
              <span>
                <strong>Image metadata, signatures &amp; history (A–Z)</strong>
                <small>
                  Re-encodes every photo locally to wipe EXIF, XMP, IPTC, GPS, camera/device, dates,
                  editing history, C2PA signatures, ICC profiles &amp; original SHA-256.
                </small>
              </span>
            </label>
            <label className="clean-option-row">
              <input
                type="checkbox"
                checked={options.removeSourceFootprint}
                onChange={() =>
                  onChange({ ...options, removeSourceFootprint: !options.removeSourceFootprint })
                }
              />
              <span>
                <strong>Remove source store footprint &amp; timestamps</strong>
                <small>
                  Omits source <code>manifest.json</code> &amp; <code>product.json</code> and
                  neutralizes all ZIP file dates.
                </small>
              </span>
            </label>
            <label className="clean-option-row">
              <input
                type="checkbox"
                checked={Boolean(options.includeSeoKit)}
                onChange={() => onChange({ ...options, includeSeoKit: !options.includeSeoKit })}
              />
              <span>
                <strong>SEO CSV, ImageObject JSON-LD &amp; Google XML Sitemap</strong>
                <small>
                  Adds <code>seo-kit/seo-import.csv</code>, <code>image-sitemap.xml</code>,{" "}
                  <code>google-merchant-feed.tsv</code> &amp; <code>product-schemas.json</code> for{" "}
                  <code>{options.brandDomain?.trim() || "yourstore.com"}</code>.
                </small>
              </span>
            </label>
            <label className="clean-option-row">
              <input
                type="checkbox"
                checked={Boolean(options.includeAdGrowthKit)}
                onChange={() =>
                  onChange({ ...options, includeAdGrowthKit: !options.includeAdGrowthKit })
                }
              />
              <span>
                <strong>Viral Reels, Pinterest 2:3 &amp; Luxury Ad Kit</strong>
                <small>
                  Renders calm <code>4:5</code> Feed, <code>2:3</code> Pinterest &amp;{" "}
                  <code>9:16</code> Story cards plus Reels hook scripts &amp; ad keywords.
                </small>
              </span>
            </label>
            <label className="clean-option-row">
              <input
                type="checkbox"
                checked={Boolean(options.injectBrandOwnership)}
                onChange={() =>
                  onChange({ ...options, injectBrandOwnership: !options.injectBrandOwnership })
                }
              />
              <span>
                <strong>Inject clean brand SEO copyright (Zero history)</strong>
                <small>
                  Writes only your Brand Title &amp; Copyright after wiping all source tags &amp;
                  camera history.
                </small>
              </span>
            </label>
          </div>

          <div className="clean-chip-groups">
            <div className="clean-chip-row">
              <span>Format</span>
              <div className="clean-chips">
                {FORMAT_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={outputFormat === item.value ? "is-selected" : ""}
                    onClick={() => onChange({ ...options, outputFormat: item.value })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="clean-chip-row">
              <span>Max size</span>
              <div className="clean-chips">
                {SIZE_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={maxDimension === item.value ? "is-selected" : ""}
                    onClick={() => onChange({ ...options, maxDimension: item.value })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="clean-chip-row">
              <span>Framing</span>
              <div className="clean-chips">
                {FRAME_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={frameMode === item.value ? "is-selected" : ""}
                    onClick={() => onChange({ ...options, frameMode: item.value })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="clean-chip-row">
              <span>Filenames</span>
              <div className="clean-chips">
                {FILENAME_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={filenameMode === item.value ? "is-selected" : ""}
                    onClick={() =>
                      onChange({
                        ...options,
                        filenameMode: item.value,
                        cleanFilenames: item.value !== "original",
                      })
                    }
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="clean-popover-actions">
            <Button
              type="button"
              size="sm"
              variant={options.includeSeoKit && outputFormat === "webp" ? "default" : "outline"}
              onClick={() =>
                onChange({
                  ...DEFAULT_SEO_CLEAN_OPTIONS,
                  brandName: options.brandName || DEFAULT_SEO_CLEAN_OPTIONS.brandName,
                  brandDomain: options.brandDomain || DEFAULT_SEO_CLEAN_OPTIONS.brandDomain,
                  imageNamePrefix: options.imageNamePrefix,
                })
              }
            >
              SEO Boost
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                onChange({
                  ...FULL_CLEAN_OPTIONS,
                  outputFormat: "original",
                  maxDimension: 0,
                  frameMode: "original",
                  filenameMode: "neutral",
                  includeSeoKit: false,
                  includeAdGrowthKit: false,
                  brandName: options.brandName,
                  brandDomain: options.brandDomain,
                  imageNamePrefix: options.imageNamePrefix,
                })
              }
            >
              Neutral Clean
            </Button>
            <Button
              type="button"
              size="sm"
              variant={!anyEnabled ? "default" : "ghost"}
              onClick={() =>
                onChange({
                  ...NO_CLEAN_OPTIONS,
                  brandName: options.brandName,
                  brandDomain: options.brandDomain,
                  imageNamePrefix: options.imageNamePrefix,
                })
              }
            >
              Original
            </Button>
          </div>

          <div className="clean-popover-note">
            <LockKeyhole aria-hidden="true" />
            <span>
              All image scrubbing, WebP conversion &amp; SEO generation run 100% locally in your
              browser.
            </span>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Index() {
  const [storeInput, setStoreInput] = useState(DEFAULT_STORE_URL);
  const [store, setStore] = useState(DEFAULT_STORE_URL);
  const [collections, setCollections] = useState<ShopifyCollection[]>([]);
  const [activeCollection, setActiveCollection] = useState<ShopifyCollection | null>(null);
  const [products, setProducts] = useState<ShopifyProductSummary[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [collectionSearch, setCollectionSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [productFilterChip, setProductFilterChip] = useState<"all" | "multi" | "selected">("all");
  const [indexingCollection, setIndexingCollection] = useState(false);
  const [selectedCollectionHandles, setSelectedCollectionHandles] = useState<Set<string>>(
    new Set(),
  );
  const [selectedProductsByCollection, setSelectedProductsByCollection] = useState<
    Map<string, ShopifyProductSummary[]>
  >(new Map());
  const [loadingCollections, setLoadingCollections] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [selectingAllProducts, setSelectingAllProducts] = useState(false);
  const [bulkSelectionStatus, setBulkSelectionStatus] = useState("");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [exportIssues, setExportIssues] = useState<{ count: number; messages: string[] } | null>(
    null,
  );
  const [cleanOptions, setCleanOptions] = useState<ArchiveCleanOptions>(getInitialCleanOptions);
  const [recentJobs, setRecentJobs] = useState<ExportJobRecord[]>(() => loadExportJobs());
  const [sourceMode, setSourceMode] = useState<"shopify" | "weblink">("shopify");
  const [weblinkInput, setWeblinkInput] = useState("");
  const [weblinkScan, setWeblinkScan] = useState<WeblinkScanResult | null>(null);
  const [weblinkLoading, setWeblinkLoading] = useState(false);
  const [weblinkSearch, setWeblinkSearch] = useState("");
  const [weblinkFilterChip, setWeblinkFilterChip] = useState<
    "all" | "images" | "videos" | "selected"
  >("all");
  const [selectedWeblinkIds, setSelectedWeblinkIds] = useState<Set<string>>(new Set());
  const [weblinkPreviewAsset, setWeblinkPreviewAsset] = useState<WeblinkAsset | null>(null);
  const [nonShopifyFallbackUrl, setNonShopifyFallbackUrl] = useState("");
  const [folderPrompt, setFolderPrompt] = useState<{
    scope: "selected" | "collection" | "checked-collections" | "weblink-selected" | "weblink-all";
    defaultFolderName: string;
    description: string;
  } | null>(null);
  const [previewProduct, setPreviewProduct] = useState<{
    summary: ShopifyProductSummary;
    detail: ShopifyProductDetail | null;
    loading: boolean;
    error: string;
  } | null>(null);

  const collectionsAbortRef = useRef<AbortController | null>(null);
  const productsAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const selectAllAbortRef = useRef<AbortController | null>(null);
  const weblinkAbortRef = useRef<AbortController | null>(null);
  const productsLoadSentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRecentJobs(loadExportJobs());
    return subscribeExportJobs(() => setRecentJobs(loadExportJobs()));
  }, []);

  const updateCleanOptions = useCallback((next: ArchiveCleanOptions) => {
    setCleanOptions(next);
    persistCleanPrefs(next);
  }, []);

  const filteredCollections = useMemo(() => {
    const query = collectionSearch.trim().toLowerCase();
    if (!query) return collections;
    return collections.filter(
      (item) =>
        item.title.toLowerCase().includes(query) || item.handle.toLowerCase().includes(query),
    );
  }, [collections, collectionSearch]);

  const selectedCollections = useMemo(
    () => collections.filter((collection) => selectedCollectionHandles.has(collection.handle)),
    [collections, selectedCollectionHandles],
  );

  const productSelectionTargets =
    selectedCollections.length > 0
      ? selectedCollections
      : activeCollection
        ? [activeCollection]
        : [];

  const activeSelectedProducts = useMemo(
    () =>
      activeCollection ? (selectedProductsByCollection.get(activeCollection.handle) ?? []) : [],
    [activeCollection, selectedProductsByCollection],
  );

  const selectedProductHandles = useMemo(
    () => new Set(activeSelectedProducts.map((product) => product.handle)),
    [activeSelectedProducts],
  );

  const filteredProducts = useMemo(() => {
    return products.filter((product) => {
      if (productFilterChip === "multi" && (product.images?.length ?? 0) < 3) return false;
      if (productFilterChip === "selected" && !selectedProductHandles.has(product.handle)) {
        return false;
      }
      return productMatchesDeepQuery(product, productSearch);
    });
  }, [productFilterChip, productSearch, products, selectedProductHandles]);

  const selectedProductsCount = useMemo(
    () =>
      Array.from(selectedProductsByCollection.values()).reduce(
        (total, selectedItems) => total + selectedItems.length,
        0,
      ),
    [selectedProductsByCollection],
  );

  const selectedProductSelections = useMemo<CollectionProductSelection[]>(
    () =>
      collections.flatMap((collection) => {
        const selectedItems = selectedProductsByCollection.get(collection.handle) ?? [];
        return selectedItems.length > 0 ? [{ collection, products: selectedItems }] : [];
      }),
    [collections, selectedProductsByCollection],
  );

  const allVisibleSelected =
    filteredProducts.length > 0 &&
    filteredProducts.every((product) => selectedProductHandles.has(product.handle));

  const allVisibleCollectionsSelected =
    filteredCollections.length > 0 &&
    filteredCollections.every((collection) => selectedCollectionHandles.has(collection.handle));

  const weblinkAssets = useMemo(() => weblinkScan?.assets ?? [], [weblinkScan]);
  const filteredWeblinkAssets = useMemo(() => {
    const q = weblinkSearch.trim().toLowerCase();
    return weblinkAssets.filter((asset) => {
      if (weblinkFilterChip === "images" && asset.kind !== "image") return false;
      if (weblinkFilterChip === "videos" && asset.kind !== "video") return false;
      if (weblinkFilterChip === "selected" && !selectedWeblinkIds.has(asset.id)) return false;
      if (!q) return true;
      return (
        asset.filename.toLowerCase().includes(q) ||
        asset.label.toLowerCase().includes(q) ||
        asset.url.toLowerCase().includes(q)
      );
    });
  }, [selectedWeblinkIds, weblinkAssets, weblinkFilterChip, weblinkSearch]);

  const selectedWeblinkAssets = useMemo(
    () => weblinkAssets.filter((asset) => selectedWeblinkIds.has(asset.id)),
    [selectedWeblinkIds, weblinkAssets],
  );

  const allVisibleWeblinkSelected =
    filteredWeblinkAssets.length > 0 &&
    filteredWeblinkAssets.every((asset) => selectedWeblinkIds.has(asset.id));

  const openCollection = useCallback(async (collection: ShopifyCollection, storeOrigin: string) => {
    productsAbortRef.current?.abort();
    const controller = new AbortController();
    productsAbortRef.current = controller;

    setActiveCollection(collection);
    setProducts([]);
    setPage(1);
    setHasMore(false);
    setProductSearch("");
    setProductFilterChip("all");
    setBulkSelectionStatus("");
    setError("");
    setNotice("");
    setLoadingProducts(true);

    try {
      const results = await fetchCollectionProducts(
        storeOrigin,
        collection.handle,
        1,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setProducts(results);
      setHasMore(results.length === SHOPIFY_PAGE_SIZE);
      if (results.length === 0) setNotice("This collection has no publicly listed products.");
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) return;
      setError(
        cause instanceof Error ? cause.message : "Could not load products for this collection.",
      );
    } finally {
      if (productsAbortRef.current === controller) {
        setLoadingProducts(false);
      }
    }
  }, []);

  const loadCollectionList = useCallback(
    async (nextStore: string, isUserSubmit = false) => {
      collectionsAbortRef.current?.abort();
      productsAbortRef.current?.abort();
      selectAllAbortRef.current?.abort();
      setSelectingAllProducts(false);
      setBulkSelectionStatus("");
      setNonShopifyFallbackUrl("");
      const controller = new AbortController();
      collectionsAbortRef.current = controller;

      setLoadingCollections(true);
      setLoadingProducts(false);
      setError("");
      setNotice("");

      try {
        const parsedTarget = parseStoreLinkTarget(nextStore);
        const origin = parsedTarget.origin;
        setStoreInput(origin);
        persistStoreAddress(origin);

        const results = await fetchCollections(origin, controller.signal);
        if (controller.signal.aborted) return;

        const sorted = [...results].sort((a, b) => a.title.localeCompare(b.title));
        setStore(origin);
        setCollections(sorted);
        setActiveCollection(null);
        setProducts([]);
        setPage(1);
        setHasMore(false);
        setSelectedCollectionHandles(new Set());
        setSelectedProductsByCollection(new Map());

        if (sorted.length === 0) {
          setNotice("No public collections were found for this store.");
          return;
        }
        const matchedCollection = parsedTarget.collectionHandle
          ? sorted.find((collection) => collection.handle === parsedTarget.collectionHandle)
          : undefined;
        const firstCollection =
          matchedCollection ?? sorted.find((collection) => collection.products_count > 0);
        if (firstCollection) {
          void openCollection(firstCollection, origin);
        }
        if (parsedTarget.productHandle) {
          setProductSearch(parsedTarget.productHandle);
        }
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) return;
        setCollections([]);
        setActiveCollection(null);
        setProducts([]);
        setSelectedCollectionHandles(new Set());
        setSelectedProductsByCollection(new Map());
        const errMessage = cause instanceof Error ? cause.message : "Could not read this store.";
        setError(errMessage);
        if (isUserSubmit && /did not return public shopify|returned 404/i.test(errMessage)) {
          const normalizedLink = nextStore.trim().includes("://")
            ? nextStore.trim()
            : `https://${nextStore.trim()}`;
          setNonShopifyFallbackUrl(normalizedLink);
        }
      } finally {
        if (collectionsAbortRef.current === controller) {
          setLoadingCollections(false);
        }
      }
    },
    [openCollection],
  );

  const loadWeblink = useCallback(async (rawUrl: string) => {
    weblinkAbortRef.current?.abort();
    const controller = new AbortController();
    weblinkAbortRef.current = controller;

    setSourceMode("weblink");
    setWeblinkInput(rawUrl);
    setWeblinkLoading(true);
    setError("");
    setNotice("");
    setNonShopifyFallbackUrl("");
    setWeblinkSearch("");
    setWeblinkFilterChip("all");

    try {
      const result = await scanWeblinkUrl(rawUrl, controller.signal);
      if (controller.signal.aborted) return;
      setWeblinkScan(result);
      setSelectedWeblinkIds(new Set());
      if (result.assets.length === 0) {
        setNotice("No public images or videos were found on that link.");
      } else {
        const videoCount = result.assets.filter((item) => item.kind === "video").length;
        const imageCount = result.assets.length - videoCount;
        setNotice(
          `Found ${imageCount} image${imageCount === 1 ? "" : "s"} and ${videoCount} video${videoCount === 1 ? "" : "s"} from ${result.pageTitle}.`,
        );
      }
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) return;
      setWeblinkScan(null);
      setError(cause instanceof Error ? cause.message : "Could not scan this web link.");
    } finally {
      if (weblinkAbortRef.current === controller) {
        setWeblinkLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadCollectionList(getInitialStoreAddress());
    return () => {
      collectionsAbortRef.current?.abort();
      productsAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      selectAllAbortRef.current?.abort();
      weblinkAbortRef.current?.abort();
    };
  }, [loadCollectionList]);

  const loadMore = useCallback(
    async (force = false) => {
      if (!activeCollection || loadingProducts || !hasMore || (productSearch && !force)) return;
      productsAbortRef.current?.abort();
      const controller = new AbortController();
      productsAbortRef.current = controller;

      const nextPage = page + 1;
      setLoadingProducts(true);
      setError("");
      try {
        const results = await fetchCollectionProducts(
          store,
          activeCollection.handle,
          nextPage,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setProducts((current) => mergeUniqueProducts(current, results));
        setPage(nextPage);
        setHasMore(results.length === SHOPIFY_PAGE_SIZE);
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) return;
        setError(cause instanceof Error ? cause.message : "Could not load more products.");
      } finally {
        if (productsAbortRef.current === controller) {
          setLoadingProducts(false);
        }
      }
    },
    [activeCollection, hasMore, loadingProducts, page, productSearch, store],
  );

  const indexRemainingCollectionPages = async () => {
    if (!activeCollection || !hasMore || indexingCollection || loadingProducts) return;
    productsAbortRef.current?.abort();
    const controller = new AbortController();
    productsAbortRef.current = controller;

    setIndexingCollection(true);
    setError("");
    try {
      let currentPage = page;
      let canContinue: boolean = hasMore;
      let gathered = [...products];
      while (canContinue) {
        if (controller.signal.aborted) return;
        currentPage += 1;
        const batch = await fetchCollectionProducts(
          store,
          activeCollection.handle,
          currentPage,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        gathered = mergeUniqueProducts(gathered, batch);
        setProducts(gathered);
        setPage(currentPage);
        canContinue = batch.length === SHOPIFY_PAGE_SIZE;
      }
      setHasMore(false);
    } catch (cause) {
      if (!controller.signal.aborted && !isAbortError(cause)) {
        setError(cause instanceof Error ? cause.message : "Could not index remaining products.");
      }
    } finally {
      if (productsAbortRef.current === controller) {
        setIndexingCollection(false);
      }
    }
  };

  useEffect(() => {
    const sentinel = productsLoadSentinelRef.current;
    if (
      !sentinel ||
      !activeCollection ||
      !hasMore ||
      loadingProducts ||
      indexingCollection ||
      productSearch ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: "520px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [activeCollection, hasMore, indexingCollection, loadMore, loadingProducts, productSearch]);

  const openProductPreview = async (summary: ShopifyProductSummary) => {
    setPreviewProduct({ summary, detail: null, loading: true, error: "" });
    try {
      const detail = await fetchProductDetail(store, summary.handle);
      setPreviewProduct({ summary, detail, loading: false, error: "" });
    } catch (cause) {
      setPreviewProduct({
        summary,
        detail: null,
        loading: false,
        error: cause instanceof Error ? cause.message : "Could not load full product details.",
      });
    }
  };

  const toggleProduct = (product: ShopifyProductSummary) => {
    if (!activeCollection) return;
    setSelectedProductsByCollection((current) => {
      const next = new Map(current);
      const existing = next.get(activeCollection.handle) ?? [];
      const isSelected = existing.some((item) => item.handle === product.handle);
      const updated = isSelected
        ? existing.filter((item) => item.handle !== product.handle)
        : [...existing, product];
      if (updated.length > 0) next.set(activeCollection.handle, updated);
      else next.delete(activeCollection.handle);
      return next;
    });
  };

  const toggleVisibleProducts = () => {
    if (!activeCollection) return;
    setSelectedProductsByCollection((current) => {
      const next = new Map(current);
      const existing = next.get(activeCollection.handle) ?? [];
      const updated = allVisibleSelected
        ? existing.filter(
            (product) => !filteredProducts.some((visible) => visible.handle === product.handle),
          )
        : mergeUniqueProducts(existing, filteredProducts);
      if (updated.length > 0) next.set(activeCollection.handle, updated);
      else next.delete(activeCollection.handle);
      return next;
    });
  };

  const toggleVisibleCollections = () => {
    setSelectedCollectionHandles((current) => {
      const next = new Set(current);
      if (allVisibleCollectionsSelected) {
        filteredCollections.forEach((collection) => next.delete(collection.handle));
      } else {
        filteredCollections.forEach((collection) => next.add(collection.handle));
      }
      return next;
    });
  };

  const toggleCollection = (handle: string, checked: boolean) => {
    setSelectedCollectionHandles((current) => {
      const next = new Set(current);
      if (checked) next.add(handle);
      else next.delete(handle);
      return next;
    });
  };

  const selectAllProductsFromCollections = async () => {
    if (productSelectionTargets.length === 0 || selectingAllProducts || exporting) return;
    const controller = new AbortController();
    selectAllAbortRef.current = controller;
    setSelectingAllProducts(true);
    setBulkSelectionStatus("Preparing collection product lists…");
    setError("");
    setNotice("");

    try {
      const gatheredSelections: CollectionProductSelection[] = [];
      for (const collection of productSelectionTargets) {
        let currentPage = 1;
        let pageResults: ShopifyProductSummary[] = [];
        let allProducts: ShopifyProductSummary[] = [];
        do {
          pageResults = await fetchCollectionProducts(
            store,
            collection.handle,
            currentPage,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          allProducts = mergeUniqueProducts(allProducts, pageResults);
          const expected = collection.products_count > 0 ? `/${collection.products_count}` : "";
          setBulkSelectionStatus(
            `${collection.title} · ${allProducts.length}${expected} products found`,
          );
          currentPage += 1;
        } while (pageResults.length === SHOPIFY_PAGE_SIZE);
        gatheredSelections.push({ collection, products: allProducts });
      }

      if (controller.signal.aborted) return;
      setSelectedProductsByCollection((current) => {
        const next = new Map(current);
        for (const selection of gatheredSelections) {
          if (selection.products.length > 0) {
            next.set(selection.collection.handle, selection.products);
          } else {
            next.delete(selection.collection.handle);
          }
        }
        return next;
      });

      const totalProducts = gatheredSelections.reduce(
        (total, selection) => total + selection.products.length,
        0,
      );
      const activeSelection = gatheredSelections.find(
        (selection) => selection.collection.handle === activeCollection?.handle,
      );
      if (activeSelection) {
        setProducts(activeSelection.products);
        setPage(Math.max(1, Math.ceil(activeSelection.products.length / SHOPIFY_PAGE_SIZE)));
        setHasMore(false);
      }
      setBulkSelectionStatus(
        `Selected ${totalProducts} products from ${gatheredSelections.length} collection${gatheredSelections.length === 1 ? "" : "s"}.`,
      );
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) {
        setNotice("Product selection cancelled.");
      } else {
        setError(cause instanceof Error ? cause.message : "Could not select collection products.");
      }
    } finally {
      if (selectAllAbortRef.current === controller) {
        selectAllAbortRef.current = null;
        setSelectingAllProducts(false);
      }
    }
  };

  const toggleWeblinkAsset = (id: string) => {
    setSelectedWeblinkIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleVisibleWeblinkAssets = () => {
    setSelectedWeblinkIds((current) => {
      const next = new Set(current);
      if (allVisibleWeblinkSelected) {
        filteredWeblinkAssets.forEach((asset) => next.delete(asset.id));
      } else {
        filteredWeblinkAssets.forEach((asset) => next.add(asset.id));
      }
      return next;
    });
  };

  const cancelExport = () => {
    exportAbortRef.current?.abort();
  };

  const exportProducts = async (
    customFolderName: string,
    pickedDir: LocalDirectoryHandle | null,
  ) => {
    if (selectedProductSelections.length === 0 || exporting || selectingAllProducts) return;
    const firstSelection = selectedProductSelections[0];
    if (!firstSelection) return;
    const effectiveClean: ArchiveCleanOptions = {
      ...cleanOptions,
      customFolderName,
    };
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setError("");
    setNotice("");
    setExportIssues(null);
    setProgress({
      product: 0,
      productCount: selectedProductsCount,
      asset: 0,
      assetCount: 0,
      label: `Preparing ${customFolderName}/`,
      phase: "products",
      filesDownloaded: 0,
      filesTotal: 0,
      filesSkipped: 0,
      filesPending: 0,
      productsPending: selectedProductsCount,
      percent: 0,
      bytesDownloaded: 0,
    });
    try {
      const { blob, result } = await createCollectionsArchive(
        store,
        selectedProductSelections,
        setProgress,
        controller.signal,
        effectiveClean,
      );
      const archiveFilename = getArchiveDownloadFilename(
        selectedProductSelections.length > 1
          ? "selected-collections"
          : firstSelection.collection.handle,
        effectiveClean,
      );
      let savedNote = "";
      if (pickedDir) {
        const saved = await saveZipArchiveToDirectory(pickedDir, customFolderName, blob);
        savedNote = ` Saved directly to ${pickedDir.name}/${saved.targetFolderName}/ (${saved.filesWritten} files).`;
      } else {
        downloadArchive(blob, archiveFilename);
      }
      setNotice(formatExportNotice(result, effectiveClean, "selected") + savedNote);
      setExportIssues({ count: result.skipped, messages: result.failures ?? [] });
      recordExportJob({
        action: isCleanModeActive(effectiveClean) ? "Clean A–Z Export" : "Media Export ZIP",
        target: `${customFolderName}/ (${result.products} product(s))`,
        status: result.skipped > 0 ? "partial" : "succeeded",
        done: result.files,
        failed: result.skipped,
        total: result.files + result.skipped,
        bytesLabel: formatProgressBytes(blob.size),
      });
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) {
        setNotice("Export cancelled.");
        recordExportJob({
          action: "Selected Export ZIP",
          target: `${customFolderName}/ (${selectedProductsCount} products)`,
          status: "cancelled",
          done: progress?.filesDownloaded ?? 0,
          failed: progress?.filesSkipped ?? 0,
          total: progress?.filesTotal ?? 0,
        });
      } else {
        setError(cause instanceof Error ? cause.message : "The archive could not be prepared.");
      }
    } finally {
      exportAbortRef.current = null;
      setExporting(false);
      setProgress(null);
    }
  };

  const exportVisibleCollection = async (
    customFolderName: string,
    pickedDir: LocalDirectoryHandle | null,
  ) => {
    if (!activeCollection || exporting || selectingAllProducts || products.length === 0) return;
    const effectiveClean: ArchiveCleanOptions = {
      ...cleanOptions,
      customFolderName,
    };
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setError("");
    setNotice("");
    setExportIssues(null);
    const estTotal = Math.max(activeCollection.products_count, products.length);
    setProgress({
      product: products.length,
      productCount: estTotal,
      asset: 0,
      assetCount: 0,
      label: `Finding products for ${customFolderName}/`,
      phase: "products",
      filesDownloaded: 0,
      filesTotal: 0,
      filesSkipped: 0,
      filesPending: 0,
      productsPending: Math.max(0, estTotal - products.length),
      percent: 5,
      bytesDownloaded: 0,
    });
    try {
      let allProducts = [...products];
      let nextPage = page;
      let canContinue = hasMore;
      while (canContinue) {
        if (controller.signal.aborted) break;
        nextPage += 1;
        const nextProducts = await fetchCollectionProducts(
          store,
          activeCollection.handle,
          nextPage,
          controller.signal,
        );
        allProducts = mergeUniqueProducts(allProducts, nextProducts);
        canContinue = nextProducts.length === SHOPIFY_PAGE_SIZE;
        const nextCount = Math.max(activeCollection.products_count, allProducts.length);
        setProgress({
          product: allProducts.length,
          productCount: nextCount,
          asset: 0,
          assetCount: 0,
          label: `Finding products for ${customFolderName}/`,
          phase: "products",
          filesDownloaded: 0,
          filesTotal: 0,
          filesSkipped: 0,
          filesPending: 0,
          productsPending: Math.max(0, nextCount - allProducts.length),
          percent: Math.min(10, Math.round((allProducts.length / Math.max(1, nextCount)) * 10)),
          bytesDownloaded: 0,
        });
      }
      if (!controller.signal.aborted) {
        setProducts(allProducts);
        setPage(nextPage);
        setHasMore(false);
      }

      const { blob, result } = await createProductsArchive(
        store,
        activeCollection,
        allProducts,
        setProgress,
        controller.signal,
        effectiveClean,
      );
      const archiveFilename = getArchiveDownloadFilename(activeCollection.handle, effectiveClean);
      let savedNote = "";
      if (pickedDir) {
        const saved = await saveZipArchiveToDirectory(pickedDir, customFolderName, blob);
        savedNote = ` Saved directly to ${pickedDir.name}/${saved.targetFolderName}/ (${saved.filesWritten} files).`;
      } else {
        downloadArchive(blob, archiveFilename);
      }
      setNotice(formatExportNotice(result, effectiveClean, "collection") + savedNote);
      setExportIssues({ count: result.skipped, messages: result.failures ?? [] });
      recordExportJob({
        action: isCleanModeActive(effectiveClean) ? "Clean A–Z Collection" : "Collection Media ZIP",
        target: `${customFolderName}/ (${activeCollection.title})`,
        status: result.skipped > 0 ? "partial" : "succeeded",
        done: result.files,
        failed: result.skipped,
        total: result.files + result.skipped,
        bytesLabel: formatProgressBytes(blob.size),
      });
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) {
        setNotice("Export cancelled.");
      } else {
        setError(cause instanceof Error ? cause.message : "The archive could not be prepared.");
      }
    } finally {
      exportAbortRef.current = null;
      setExporting(false);
      setProgress(null);
    }
  };

  const exportCheckedCollections = async (
    customFolderName: string,
    pickedDir: LocalDirectoryHandle | null,
  ) => {
    if (selectedCollections.length === 0 || exporting || selectingAllProducts) return;
    const effectiveClean: ArchiveCleanOptions = {
      ...cleanOptions,
      customFolderName,
    };
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setError("");
    setNotice("");
    setExportIssues(null);
    const estTotal = selectedCollections.reduce((sum, item) => sum + item.products_count, 0);
    setProgress({
      product: 0,
      productCount: estTotal,
      asset: 0,
      assetCount: 0,
      label: `Gathering collections for ${customFolderName}/`,
      phase: "products",
      filesDownloaded: 0,
      filesTotal: 0,
      filesSkipped: 0,
      filesPending: 0,
      productsPending: estTotal,
      percent: 0,
      bytesDownloaded: 0,
    });

    try {
      const selections: CollectionProductSelection[] = [];
      let foundCount = 0;
      for (const collection of selectedCollections) {
        let currentPage = 1;
        let pageResults: ShopifyProductSummary[] = [];
        let allProducts: ShopifyProductSummary[] = [];
        do {
          pageResults = await fetchCollectionProducts(
            store,
            collection.handle,
            currentPage,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          allProducts = mergeUniqueProducts(allProducts, pageResults);
          currentPage += 1;
        } while (pageResults.length === SHOPIFY_PAGE_SIZE);

        foundCount += allProducts.length;
        if (allProducts.length > 0) {
          selections.push({ collection, products: allProducts });
        }
        const totalExpected = Math.max(foundCount, estTotal);
        setProgress({
          product: foundCount,
          productCount: totalExpected,
          asset: 0,
          assetCount: 0,
          label: `Indexed ${collection.title}`,
          phase: "products",
          filesDownloaded: 0,
          filesTotal: 0,
          filesSkipped: 0,
          filesPending: 0,
          productsPending: Math.max(0, totalExpected - foundCount),
          percent: Math.min(10, Math.round((foundCount / Math.max(1, totalExpected)) * 10)),
          bytesDownloaded: 0,
        });
      }

      const { blob, result } = await createCollectionsArchive(
        store,
        selections,
        setProgress,
        controller.signal,
        effectiveClean,
      );
      const firstHandle = selections[0]?.collection.handle ?? "selected-collections";
      const archiveFilename = getArchiveDownloadFilename(
        selections.length > 1 ? "selected-collections" : firstHandle,
        effectiveClean,
      );
      let savedNote = "";
      if (pickedDir) {
        const saved = await saveZipArchiveToDirectory(pickedDir, customFolderName, blob);
        savedNote = ` Saved directly to ${pickedDir.name}/${saved.targetFolderName}/ (${saved.filesWritten} files).`;
      } else {
        downloadArchive(blob, archiveFilename);
      }
      setNotice(formatExportNotice(result, effectiveClean, "collection") + savedNote);
      setExportIssues({ count: result.skipped, messages: result.failures ?? [] });
      recordExportJob({
        action: isCleanModeActive(effectiveClean)
          ? "Multi-Collection Clean"
          : "Multi-Collection ZIP",
        target: `${customFolderName}/ (${selections.length} collection(s))`,
        status: result.skipped > 0 ? "partial" : "succeeded",
        done: result.files,
        failed: result.skipped,
        total: result.files + result.skipped,
        bytesLabel: formatProgressBytes(blob.size),
      });
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) {
        setNotice("Export cancelled.");
      } else {
        setError(
          cause instanceof Error ? cause.message : "The collections archive could not be prepared.",
        );
      }
    } finally {
      exportAbortRef.current = null;
      setExporting(false);
      setProgress(null);
    }
  };

  const exportWeblinkAssets = async (
    targetAssets: WeblinkAsset[],
    customFolderName: string,
    pickedDir: LocalDirectoryHandle | null,
  ) => {
    if (!weblinkScan || targetAssets.length === 0 || exporting) return;
    const effectiveClean: ArchiveCleanOptions = {
      ...cleanOptions,
      customFolderName,
    };
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setError("");
    setNotice("");
    setExportIssues(null);
    setProgress({
      product: 1,
      productCount: 1,
      asset: 0,
      assetCount: targetAssets.length,
      label: `Downloading to ${customFolderName}/`,
      phase: "media",
      filesDownloaded: 0,
      filesTotal: targetAssets.length,
      filesSkipped: 0,
      bytesDownloaded: 0,
    });

    try {
      const { blob, result, folderName } = await createWeblinkArchive(
        weblinkScan,
        targetAssets,
        setProgress,
        controller.signal,
        effectiveClean,
      );
      let savedNote = ` (${folderName}.zip -> ${folderName}/)`;
      if (pickedDir) {
        const saved = await saveZipArchiveToDirectory(pickedDir, folderName, blob);
        savedNote = ` · Saved directly to ${pickedDir.name}/${saved.targetFolderName}/ (${saved.filesWritten} files).`;
      } else {
        downloadArchive(blob, `${folderName}.zip`);
      }
      setNotice(
        `Downloaded ${result.files} media file(s) into folder "${folderName}"${
          result.cleanedImages ? ` · ${result.cleanedImages} scrubbed A–Z` : ""
        }${savedNote}`,
      );
      setExportIssues({ count: result.skipped, messages: result.failures ?? [] });
      recordExportJob({
        action: isCleanModeActive(effectiveClean) ? "Weblink Clean Export" : "Weblink Media ZIP",
        target: `${folderName}/ (${result.files} files)`,
        status: result.skipped > 0 ? "partial" : "succeeded",
        done: result.files,
        failed: result.skipped,
        total: result.files + result.skipped,
        bytesLabel: formatProgressBytes(blob.size),
      });
    } catch (cause) {
      if (controller.signal.aborted || isAbortError(cause)) {
        setNotice("Weblink export cancelled.");
      } else {
        setError(cause instanceof Error ? cause.message : "Could not export web link media.");
      }
    } finally {
      exportAbortRef.current = null;
      setExporting(false);
      setProgress(null);
    }
  };

  const requestDownload = (
    scope: "selected" | "collection" | "checked-collections" | "weblink-selected" | "weblink-all",
  ) => {
    if (exporting || selectingAllProducts) return;
    if (scope === "selected") {
      const firstSel = selectedProductSelections[0];
      const baseName =
        selectedProductSelections.length > 1
          ? "selected-collections"
          : firstSel?.collection.title || firstSel?.collection.handle || "selected-products";
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(baseName, "selected-products"),
        description: `Download ${selectedProductsCount} selected product(s) inside this folder name.`,
      });
    } else if (scope === "collection" && activeCollection) {
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(
          activeCollection.title || activeCollection.handle,
          "collection-export",
        ),
        description: `Download the full "${activeCollection.title}" collection into this folder name.`,
      });
    } else if (scope === "checked-collections" && selectedCollections.length > 0) {
      const baseName =
        selectedCollections.length === 1
          ? selectedCollections[0]?.title || selectedCollections[0]?.handle || "collection-export"
          : "selected-collections";
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(baseName, "selected-collections"),
        description: `Download ${selectedCollections.length} checked collection(s) into this folder name.`,
      });
    } else if (scope === "weblink-selected" && weblinkScan && selectedWeblinkAssets.length > 0) {
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(
          weblinkScan.pageTitle || "weblink-media",
          "weblink-media",
        ),
        description: `Download ${selectedWeblinkAssets.length} selected media file(s) from the link into this folder name.`,
      });
    } else if (scope === "weblink-all" && weblinkScan && weblinkAssets.length > 0) {
      setFolderPrompt({
        scope,
        defaultFolderName: sanitizeDownloadFolderName(
          weblinkScan.pageTitle || "weblink-media",
          "weblink-media",
        ),
        description: `Download all ${weblinkAssets.length} image(s) & video(s) from the link into this folder name.`,
      });
    }
  };

  const handleConfirmFolderPrompt = async ({
    folderName,
    saveDirectToFolder,
  }: FolderNameConfirmPayload) => {
    if (!folderPrompt) return;
    let pickedDir: LocalDirectoryHandle | null = null;
    if (saveDirectToFolder) {
      try {
        pickedDir = await pickLocalParentDirectory();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not open PC folder picker.");
        return;
      }
      if (!pickedDir) return;
    }

    const activePrompt = folderPrompt;
    setFolderPrompt(null);

    if (activePrompt.scope === "selected") {
      await exportProducts(folderName, pickedDir);
    } else if (activePrompt.scope === "collection") {
      await exportVisibleCollection(folderName, pickedDir);
    } else if (activePrompt.scope === "checked-collections") {
      await exportCheckedCollections(folderName, pickedDir);
    } else if (activePrompt.scope === "weblink-selected") {
      await exportWeblinkAssets(selectedWeblinkAssets, folderName, pickedDir);
    } else if (activePrompt.scope === "weblink-all") {
      await exportWeblinkAssets(weblinkAssets, folderName, pickedDir);
    }
  };

  const progressPctValue = progress?.percent ?? 0;
  const progressPercent = `${progressPctValue}%`;
  const expectedCollectionTotal = activeCollection
    ? Math.max(activeCollection.products_count, products.length)
    : 0;
  const loadedRatio =
    expectedCollectionTotal > 0 ? Math.round((products.length / expectedCollectionTotal) * 100) : 0;

  return (
    <AppShell
      activeSection="catalog"
      breadcrumbGroup="Overview"
      breadcrumbPage="Shopify Catalog"
      statusText={collections.length ? `${collections.length} collections` : "Storefront browser"}
    >
      <div className="dashboard-page">
        {/* Top KPI Metric Strip matching reference dashboard */}
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-slate" />
              <span>Total Collections</span>
            </div>
            <div className="kpi-value">{collections.length}</div>
            <div className="kpi-bar">
              <span style={{ width: collections.length > 0 ? "100%" : "0%" }} />
            </div>
            <div className="kpi-foot">{selectedCollectionHandles.size} checked for export</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-green" />
              <span>Products Indexed</span>
            </div>
            <div className="kpi-value kpi-value-green">{products.length}</div>
            <div className="kpi-bar kpi-bar-green">
              <span style={{ width: `${loadedRatio}%` }} />
            </div>
            <div className="kpi-foot">
              {activeCollection
                ? `${loadedRatio}% of ${activeCollection.title}`
                : "Select a collection"}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-blue" />
              <span>Selected Queue</span>
            </div>
            <div className="kpi-value kpi-value-blue">{selectedProductsCount}</div>
            <div className="kpi-bar kpi-bar-blue">
              <span style={{ width: selectedProductsCount > 0 ? "100%" : "0%" }} />
            </div>
            <div className="kpi-foot">{selectedProductSelections.length} collection(s) queued</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className={`kpi-dot ${exporting ? "kpi-dot-amber" : "kpi-dot-green"}`} />
              <span>{exporting ? "Download Progress" : "Pending Files"}</span>
            </div>
            <div className={`kpi-value ${exporting ? "kpi-value-amber" : ""}`}>
              {exporting ? progressPercent : (progress?.filesPending ?? 0)}
            </div>
            <div className={`kpi-bar ${exporting ? "kpi-bar-amber" : "kpi-bar-green"}`}>
              <span style={{ width: exporting ? progressPercent : "0%" }} />
            </div>
            <div className="kpi-foot">
              {exporting
                ? `${progress?.filesDownloaded ?? 0} done · ${progress?.filesPending ?? 0} pending`
                : `${recentJobs.length} completed export jobs`}
            </div>
          </div>
        </div>

        {/* Live Rollout / Download Progress Card */}
        {exporting && progress && (
          <section className="saas-card live-progress-card" role="status" aria-live="polite">
            <div className="live-progress-head">
              <div>
                <strong>
                  <LoaderCircle className="animate-spin" aria-hidden="true" /> {progress.label}
                </strong>
                <span>{formatProgressDetails(progress)}</span>
              </div>
              <div className="live-progress-right">
                <span className="live-progress-pct">{progressPercent}</span>
                <Button type="button" variant="outline" size="sm" onClick={cancelExport}>
                  <X /> Cancel
                </Button>
              </div>
            </div>
            <div className="live-progress-track">
              <div className="live-progress-fill" style={{ width: progressPercent }} />
            </div>
          </section>
        )}

        <main className="workspace saas-workspace-grid">
          <aside className="collection-sidebar saas-card">
            <div className="sidebar-heading">
              <div>
                <div className="eyebrow">
                  {sourceMode === "weblink" ? "ANY WEBLINK" : "STORE LIBRARY"}
                </div>
                <h1>{sourceMode === "weblink" ? "Weblink Grabber" : "Collections"}</h1>
              </div>
              <Badge variant="outline" className="count-badge">
                {sourceMode === "weblink" ? weblinkAssets.length : collections.length}
              </Badge>
            </div>
            <div className="source-mode-tabs" role="tablist" aria-label="Import source mode">
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === "shopify"}
                className={sourceMode === "shopify" ? "is-active" : ""}
                onClick={() => {
                  setSourceMode("shopify");
                  setError("");
                }}
              >
                <Gem aria-hidden="true" /> Shopify Store
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sourceMode === "weblink"}
                className={sourceMode === "weblink" ? "is-active" : ""}
                onClick={() => {
                  setSourceMode("weblink");
                  setError("");
                }}
              >
                <Globe aria-hidden="true" /> Any Weblink
              </button>
            </div>

            {sourceMode === "shopify" ? (
              <form
                className="store-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void loadCollectionList(storeInput, true);
                }}
              >
                <label htmlFor="store-url">STORE ADDRESS</label>
                <div className="store-input-row">
                  <Input
                    id="store-url"
                    value={storeInput}
                    onChange={(event) => setStoreInput(event.target.value)}
                    placeholder="your-store.myshopify.com"
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    size="icon"
                    aria-label="Load store"
                    title="Load store"
                    disabled={loadingCollections}
                  >
                    {loadingCollections ? (
                      <LoaderCircle className="animate-spin" />
                    ) : (
                      <ArrowRight />
                    )}
                  </Button>
                </div>
              </form>
            ) : (
              <form
                className="store-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (weblinkInput.trim()) void loadWeblink(weblinkInput);
                }}
              >
                <label htmlFor="any-weblink-url">ANY WEBSITE OR MEDIA LINK</label>
                <div className="store-input-row">
                  <Input
                    id="any-weblink-url"
                    value={weblinkInput}
                    onChange={(event) => setWeblinkInput(event.target.value)}
                    placeholder="https://example.com/gallery or .mp4/.jpg"
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    size="icon"
                    aria-label="Scan web link"
                    title="Scan web link"
                    disabled={weblinkLoading || !weblinkInput.trim()}
                  >
                    {weblinkLoading ? <LoaderCircle className="animate-spin" /> : <ArrowRight />}
                  </Button>
                </div>
              </form>
            )}
            {sourceMode === "shopify" ? (
              <>
                <div className="sidebar-search">
                  <Search aria-hidden="true" />
                  <Input
                    value={collectionSearch}
                    onChange={(event) => setCollectionSearch(event.target.value)}
                    placeholder="Deep search collections…"
                    aria-label="Find a collection"
                  />
                  {collectionSearch && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Clear collection search"
                      onClick={() => setCollectionSearch("")}
                    >
                      <X />
                    </Button>
                  )}
                </div>
                <div className="collection-selection-toolbar">
                  <span>{selectedCollectionHandles.size} selected</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={toggleVisibleCollections}
                    disabled={filteredCollections.length === 0}
                  >
                    {allVisibleCollectionsSelected ? "Clear all" : "Select all"}
                  </Button>
                </div>
                <div className="collection-list" aria-label="Collections">
                  {loadingCollections && collections.length === 0 ? (
                    <div className="sidebar-loading">
                      <LoaderCircle className="animate-spin" /> Reading collections…
                    </div>
                  ) : filteredCollections.length === 0 ? (
                    <div className="sidebar-empty">No matching collections</div>
                  ) : (
                    filteredCollections.map((collection, index) => (
                      <div
                        key={collection.id}
                        className={`collection-row ${activeCollection?.id === collection.id ? "is-active" : ""}`}
                      >
                        <label className="collection-select">
                          <input
                            type="checkbox"
                            aria-label={`Select collection ${collection.title}`}
                            checked={selectedCollectionHandles.has(collection.handle)}
                            onChange={(event) =>
                              toggleCollection(collection.handle, event.target.checked)
                            }
                          />
                        </label>
                        <Button
                          type="button"
                          variant="ghost"
                          className="collection-row-main"
                          onClick={() => void openCollection(collection, store)}
                        >
                          <span className="collection-thumbnail" aria-hidden="true">
                            {collection.image?.src ? (
                              <img
                                src={getHighResolutionImageUrl(collection.image.src, store)}
                                alt=""
                                loading="lazy"
                              />
                            ) : (
                              <Gem />
                            )}
                          </span>
                          <span className="collection-index">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <span className="collection-copy">
                            <span className="collection-title">{collection.title}</span>
                            <span className="collection-count">
                              {collection.products_count} products
                            </span>
                          </span>
                          {activeCollection?.id === collection.id && (
                            <ArrowRight className="row-arrow" />
                          )}
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="weblink-sidebar-note">
                <p>
                  Paste any public website URL or direct image/video link above to extract all
                  photos and videos, scrub metadata A–Z, and download into a custom named folder.
                </p>
                {weblinkScan && (
                  <div className="weblink-sidebar-stats">
                    <strong>{weblinkScan.pageTitle}</strong>
                    <span>
                      {weblinkAssets.filter((a) => a.kind === "image").length} image(s) ·{" "}
                      {weblinkAssets.filter((a) => a.kind === "video").length} video(s)
                    </span>
                  </div>
                )}
              </div>
            )}
            <div className="sidebar-footer">
              <ShieldCheck aria-hidden="true" /> Public storefront &amp; HTTPS media only
            </div>
          </aside>

          <section className="catalog-area">
            {error && (
              <div className="message message-error" role="alert">
                <div className="message-error-body">
                  <span>{error}</span>
                  {nonShopifyFallbackUrl && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void loadWeblink(nonShopifyFallbackUrl)}
                    >
                      <Globe aria-hidden="true" /> Scan as Any Weblink instead
                    </Button>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss error"
                  onClick={() => {
                    setError("");
                    setNonShopifyFallbackUrl("");
                  }}
                >
                  <X />
                </Button>
              </div>
            )}
            {exportIssues && (exportIssues.count > 0 || exportIssues.messages.length > 0) && (
              <div className="message message-error export-issues" role="alert">
                <div>
                  <strong>
                    {exportIssues.count} item{exportIssues.count === 1 ? "" : "s"} could not be
                    added
                  </strong>
                  {exportIssues.messages.length > 0 && (
                    <ul>
                      {exportIssues.messages.map((message, index) => (
                        <li key={`${index}-${message}`}>{message}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss export issues"
                  onClick={() => setExportIssues(null)}
                >
                  <X />
                </Button>
              </div>
            )}
            {notice && (
              <div className="message message-success" role="status">
                <Check aria-hidden="true" /> <span>{notice}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Dismiss message"
                  onClick={() => setNotice("")}
                >
                  <X />
                </Button>
              </div>
            )}

            {sourceMode === "weblink" ? (
              weblinkScan ? (
                <>
                  <section className="saas-card weblink-summary-card">
                    <div>
                      <div className="eyebrow">ANY WEBLINK MEDIA GRABBER</div>
                      <h2>{weblinkScan.pageTitle}</h2>
                      <p className="weblink-source-url">{weblinkScan.sourceUrl}</p>
                    </div>
                    <Badge variant="outline">
                      {weblinkAssets.length} media file{weblinkAssets.length === 1 ? "" : "s"}
                    </Badge>
                  </section>

                  <div className="catalog-toolbar">
                    <div className="toolbar-title">
                      <div className="eyebrow">
                        EXTRACTED MEDIA ({filteredWeblinkAssets.length} SHOWN)
                      </div>
                      <h2>
                        {weblinkAssets.length} <span>files</span>
                      </h2>
                    </div>
                    <div className="toolbar-actions">
                      <div className="product-search">
                        <Search aria-hidden="true" />
                        <Input
                          aria-label="Filter web link media"
                          placeholder="Search filename, type or URL…"
                          value={weblinkSearch}
                          onChange={(event) => setWeblinkSearch(event.target.value)}
                        />
                        {weblinkSearch && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="Clear web link search"
                            onClick={() => setWeblinkSearch("")}
                          >
                            <X />
                          </Button>
                        )}
                      </div>
                      <div className="clean-chips">
                        {(
                          [
                            { id: "all", label: "All" },
                            { id: "images", label: "Images" },
                            { id: "videos", label: "Videos" },
                            { id: "selected", label: "Selected" },
                          ] as const
                        ).map((chip) => (
                          <button
                            key={chip.id}
                            type="button"
                            className={weblinkFilterChip === chip.id ? "is-selected" : ""}
                            onClick={() => setWeblinkFilterChip(chip.id)}
                          >
                            {chip.label}
                          </button>
                        ))}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="select-all-button"
                        onClick={toggleVisibleWeblinkAssets}
                        disabled={filteredWeblinkAssets.length === 0}
                      >
                        {allVisibleWeblinkSelected ? <CheckCheck /> : <Check />}{" "}
                        {allVisibleWeblinkSelected ? "Clear" : "Select all"}
                      </Button>
                    </div>
                  </div>

                  {filteredWeblinkAssets.length === 0 ? (
                    <div className="product-empty saas-card">
                      <Globe aria-hidden="true" />
                      <h3>No media items found</h3>
                      <p>Try another filter or scan a page with public images or videos.</p>
                    </div>
                  ) : (
                    <div className="product-grid">
                      {filteredWeblinkAssets.map((asset, index) => {
                        const checked = selectedWeblinkIds.has(asset.id);
                        return (
                          <article
                            key={asset.id}
                            className={`product-card saas-card ${checked ? "is-selected" : ""}`}
                          >
                            <button
                              type="button"
                              className="product-image-button"
                              onClick={() => toggleWeblinkAsset(asset.id)}
                              aria-label={`${checked ? "Deselect" : "Select"} ${asset.filename}`}
                            >
                              {asset.kind === "video" ? (
                                <video src={asset.url} muted preload="metadata" />
                              ) : (
                                <img
                                  src={asset.url}
                                  alt={asset.filename}
                                  loading={index > 5 ? "lazy" : "eager"}
                                />
                              )}
                              <span className={`product-check ${checked ? "checked" : ""}`}>
                                {checked && <Check aria-hidden="true" />}
                              </span>
                              <span className="product-image-count">
                                {asset.kind === "video" ? (
                                  <Video aria-hidden="true" />
                                ) : (
                                  <ImageIcon aria-hidden="true" />
                                )}{" "}
                                {asset.kind.toUpperCase()}
                              </span>
                            </button>
                            <div className="product-card-info">
                              <div className="product-card-meta-row">
                                <span className="product-vendor">{asset.sourceTag}</span>
                              </div>
                              <h3>{asset.filename}</h3>
                              <span className="product-handle">{asset.label}</span>
                              <div className="product-card-mini-actions">
                                <button
                                  type="button"
                                  className="product-inspect-link"
                                  onClick={() => setWeblinkPreviewAsset(asset)}
                                >
                                  <Eye aria-hidden="true" /> Preview
                                </button>
                                <Link
                                  to="/inspect"
                                  search={{ url: asset.url }}
                                  className="product-inspect-link"
                                >
                                  <ScanSearch aria-hidden="true" /> Inspect
                                </Link>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : (
                <div className="empty-library saas-card">
                  <div className="empty-orbit">
                    <Globe aria-hidden="true" />
                  </div>
                  <div className="eyebrow">ANY WEBLINK DOWNLOADER</div>
                  <h2>
                    Paste any public link
                    <br />
                    &amp; save into a folder.
                  </h2>
                  <p>
                    Enter any webpage or direct image/video HTTPS link on the left. Before download
                    starts, choose the exact folder name for your clean files.
                  </p>
                </div>
              )
            ) : activeCollection ? (
              <>
                <div className="breadcrumb-line">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="back-to-collections"
                    onClick={() => {
                      productsAbortRef.current?.abort();
                      setActiveCollection(null);
                      setProducts([]);
                    }}
                  >
                    <ArrowLeft /> Collections
                  </Button>
                  <span className="crumb-slash">/</span>
                  <span>{activeCollection.title}</span>
                </div>
                <section className="collection-cover saas-card">
                  {activeCollection.image?.src ? (
                    <img
                      src={getHighResolutionImageUrl(activeCollection.image.src, store)}
                      alt={activeCollection.image.alt || activeCollection.title}
                    />
                  ) : (
                    <div className="cover-placeholder">
                      <Gem aria-hidden="true" />
                    </div>
                  )}
                  <div className="cover-shade" />
                  <div className="cover-content">
                    <span className="cover-kicker">
                      <Sparkles aria-hidden="true" /> COLLECTION
                    </span>
                    <h2>{activeCollection.title}</h2>
                    <p>
                      {activeCollection.products_count} pieces <span>·</span>{" "}
                      {store.replace(/^https?:\/\//, "")}
                    </p>
                  </div>
                  <div className="cover-stamp">
                    MEDIA
                    <br />
                    ARCHIVE
                  </div>
                </section>

                <div className="catalog-toolbar">
                  <div className="toolbar-title">
                    <div className="eyebrow">PRODUCTS ({filteredProducts.length} SHOWN)</div>
                    <h2>
                      {products.length}
                      {activeCollection.products_count > products.length ? (
                        <span> / {activeCollection.products_count}</span>
                      ) : null}
                    </h2>
                  </div>
                  <div className="toolbar-actions">
                    <div className="product-search">
                      <Search aria-hidden="true" />
                      <Input
                        aria-label="Search products"
                        placeholder="Deep search title, SKU, vendor, type or tags…"
                        value={productSearch}
                        onChange={(event) => setProductSearch(event.target.value)}
                      />
                      {productSearch && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Clear product search"
                          onClick={() => setProductSearch("")}
                        >
                          <X />
                        </Button>
                      )}
                    </div>
                    <div className="clean-chips">
                      {(
                        [
                          { id: "all", label: "All" },
                          { id: "multi", label: "3+ photos" },
                          { id: "selected", label: "Selected" },
                        ] as const
                      ).map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          className={productFilterChip === chip.id ? "is-selected" : ""}
                          onClick={() => setProductFilterChip(chip.id)}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                    {hasMore && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void indexRemainingCollectionPages()}
                        disabled={indexingCollection || loadingProducts}
                        title="Fetch all remaining pages so deep search covers 100% of this collection"
                      >
                        {indexingCollection ? (
                          <LoaderCircle className="animate-spin" />
                        ) : (
                          <Database />
                        )}
                        {indexingCollection ? "Indexing…" : "Index all"}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="select-all-button"
                      onClick={toggleVisibleProducts}
                      disabled={filteredProducts.length === 0}
                    >
                      {allVisibleSelected ? <CheckCheck /> : <Check />}{" "}
                      {allVisibleSelected ? "Clear" : "Select page"}
                    </Button>
                  </div>
                </div>

                {loadingProducts && products.length === 0 ? (
                  <div className="product-loading">
                    <LoaderCircle className="animate-spin" />
                    <span>Opening this collection…</span>
                  </div>
                ) : filteredProducts.length === 0 ? (
                  <div className="product-empty saas-card">
                    <ImageIcon aria-hidden="true" />
                    <h3>{products.length ? "No products match" : "No listed products"}</h3>
                    <p>
                      {products.length
                        ? "Try another deep search term or index remaining pages."
                        : "This collection has no products available through the storefront."}
                    </p>
                  </div>
                ) : (
                  <div className="product-grid">
                    {filteredProducts.map((product, index) => {
                      const checked = selectedProductHandles.has(product.handle);
                      const photo = product.images?.[0]?.src;
                      return (
                        <article
                          key={product.id}
                          className={`product-card saas-card ${checked ? "is-selected" : ""}`}
                        >
                          <button
                            type="button"
                            className="product-image-button"
                            onClick={() => toggleProduct(product)}
                            aria-label={`${checked ? "Deselect" : "Select"} ${product.title}`}
                          >
                            {photo ? (
                              <img
                                src={getHighResolutionImageUrl(photo, store)}
                                alt={product.images[0]?.alt || product.title}
                                loading={index > 5 ? "lazy" : "eager"}
                              />
                            ) : (
                              <span className="product-no-image">
                                <ImageIcon aria-hidden="true" />
                              </span>
                            )}
                            <span className={`product-check ${checked ? "checked" : ""}`}>
                              {checked && <Check aria-hidden="true" />}
                            </span>
                            <span className="product-image-count">
                              <ImageIcon aria-hidden="true" /> {product.images?.length ?? 0}
                            </span>
                          </button>
                          <div className="product-card-info">
                            <div className="product-card-meta-row">
                              <span className="product-vendor">
                                {product.vendor || product.product_type || "PRODUCT"}
                              </span>
                            </div>
                            <h3>{product.title}</h3>
                            <span className="product-handle">/{product.handle}</span>
                            <div className="product-card-mini-actions">
                              <button
                                type="button"
                                className="product-inspect-link"
                                title={`Preview ${product.title}`}
                                onClick={() => void openProductPreview(product)}
                              >
                                <Eye aria-hidden="true" /> Preview
                              </button>
                              <Link
                                to="/inspect"
                                search={{ store, handle: product.handle }}
                                className="product-inspect-link"
                                title={`Inspect A–Z image details & PDF for ${product.title}`}
                              >
                                <ScanSearch aria-hidden="true" /> Inspect
                              </Link>
                              <Link
                                to="/rank-studio"
                                search={{ store, handle: product.handle }}
                                className="product-inspect-link"
                                title={`Open Viral & Rank Studio for ${product.title}`}
                              >
                                <Flame aria-hidden="true" /> Rank
                              </Link>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}

                {hasMore && productSearch && (
                  <div className="load-more-row">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void loadMore(true)}
                      disabled={loadingProducts}
                    >
                      {loadingProducts ? <LoaderCircle className="animate-spin" /> : null}
                      Load more products to expand search
                    </Button>
                  </div>
                )}

                {hasMore && !productSearch && (
                  <div
                    ref={productsLoadSentinelRef}
                    className="products-load-sentinel"
                    aria-live="polite"
                  >
                    {loadingProducts && (
                      <>
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                        <span>Loading more products…</span>
                      </>
                    )}
                  </div>
                )}
                {!hasMore && products.length > 0 && (
                  <div className="end-of-list">
                    END OF COLLECTION <span>✦</span>
                  </div>
                )}
              </>
            ) : (
              <div className="empty-library saas-card">
                <div className="empty-orbit">
                  <Gem aria-hidden="true" />
                </div>
                <div className="eyebrow">SHOPIFY STOREFRONT</div>
                <h2>
                  Bring every piece
                  <br />
                  into focus.
                </h2>
                <p>
                  Choose a collection to explore its products and gather original-quality photos and
                  available video into a neatly organized download.
                </p>
                <div className="empty-features">
                  <span>
                    <ImageIcon aria-hidden="true" /> Original product photos
                  </span>
                  <span>
                    <Video aria-hidden="true" /> Highest available HD video
                  </span>
                  <span>
                    <ArrowDownToLine aria-hidden="true" /> Product-by-product folders
                  </span>
                </div>
                <div className="empty-hint">
                  <ArrowLeft aria-hidden="true" /> Pick a collection from your library
                </div>
              </div>
            )}

            {/* Recent Export Jobs Table Card matching reference dashboard */}
            <section className="saas-card recent-jobs-card" id="jobs">
              <div className="saas-card-head">
                <div>
                  <h2>Recent export jobs</h2>
                  <p>Live history of ZIP downloads, tree scrubs &amp; A–Z PDF reports</p>
                </div>
                {recentJobs.length > 0 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => clearExportJobs()}>
                    <Trash2 /> Clear jobs
                  </Button>
                )}
              </div>
              {recentJobs.length === 0 ? (
                <p className="inspector-history-empty">No recent export jobs recorded yet.</p>
              ) : (
                <div className="saas-table-wrap">
                  <table className="saas-table">
                    <thead>
                      <tr>
                        <th>Action</th>
                        <th>Target</th>
                        <th>Status</th>
                        <th>Done / failed / total</th>
                        <th>Size</th>
                        <th>Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentJobs.slice(0, 8).map((job) => (
                        <tr key={job.id}>
                          <td>{job.action}</td>
                          <td>{job.target}</td>
                          <td>
                            <span className={`status-badge status-${job.status}`}>
                              {job.status}
                            </span>
                          </td>
                          <td>
                            {job.done} / {job.failed} / {job.total}
                          </td>
                          <td>{job.bytesLabel ?? "—"}</td>
                          <td>{new Date(job.createdAt).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </section>
        </main>
      </div>

      {/* Product Preview Modal */}
      {previewProduct && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewProduct.summary.title}`}
          onClick={() => setPreviewProduct(null)}
        >
          <div className="preview-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="preview-modal-head">
              <div>
                <div className="eyebrow">
                  {previewProduct.summary.vendor ||
                    previewProduct.summary.product_type ||
                    "PRODUCT"}
                </div>
                <h2>{previewProduct.summary.title}</h2>
              </div>
              <div className="preview-modal-actions">
                <Link
                  to="/rank-studio"
                  search={{ store, handle: previewProduct.summary.handle }}
                  className="product-inspect-link"
                >
                  <Flame aria-hidden="true" /> Rank &amp; Viral Kit
                </Link>
                <Link
                  to="/inspect"
                  search={{ store, handle: previewProduct.summary.handle }}
                  className="product-inspect-link"
                >
                  <ScanSearch aria-hidden="true" /> Inspect A–Z Details
                </Link>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Close preview"
                  onClick={() => setPreviewProduct(null)}
                >
                  <X />
                </Button>
              </div>
            </div>

            {previewProduct.loading ? (
              <div className="product-loading">
                <LoaderCircle className="animate-spin" />
                <span>Loading high-resolution images &amp; videos…</span>
              </div>
            ) : previewProduct.error ? (
              <p className="inspector-error" role="alert">
                {previewProduct.error}
              </p>
            ) : previewProduct.detail ? (
              <div className="preview-media-grid">
                {getProductAssets(previewProduct.detail, store).map((asset) =>
                  asset.kind === "video" ? (
                    <div key={asset.url} className="preview-media-item">
                      <video controls preload="metadata" src={asset.url} />
                      <span>{asset.label}</span>
                    </div>
                  ) : (
                    <div key={asset.url} className="preview-media-item">
                      <img src={asset.url} alt={previewProduct.summary.title} loading="lazy" />
                      <span>{asset.label}</span>
                    </div>
                  ),
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {sourceMode === "shopify" && selectedProductsCount > 0 && (
        <div className="download-dock">
          <div className="dock-selection">
            <span className="dock-check">
              <Check aria-hidden="true" />
            </span>
            <strong>{selectedProductsCount}</strong> product
            {selectedProductsCount === 1 ? "" : "s"} selected
          </div>
          {bulkSelectionStatus && (
            <span className="bulk-selection-status" role="status">
              {bulkSelectionStatus}
            </span>
          )}
          {exporting && (
            <div className="export-progress" role="status" aria-live="polite">
              <LoaderCircle className="animate-spin" />
              <div className="export-progress-copy">
                <span>{progress?.label ?? "Preparing download…"}</span>
                <span>{formatProgressDetails(progress)}</span>
              </div>
              <span>{progressPercent}</span>
            </div>
          )}
          <div className="dock-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void selectAllProductsFromCollections()}
              disabled={exporting || selectingAllProducts || productSelectionTargets.length === 0}
            >
              {selectingAllProducts ? <LoaderCircle className="animate-spin" /> : <CheckCheck />}
              {selectingAllProducts ? "Selecting…" : "Select all products"}
            </Button>
            <CleanExportControl
              options={cleanOptions}
              onChange={updateCleanOptions}
              disabled={exporting}
            />
            {exporting ? (
              <Button type="button" variant="outline" size="sm" onClick={cancelExport}>
                <X /> Cancel
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedProductsByCollection(new Map())}
              >
                Clear
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="download-current"
              onClick={() => requestDownload("selected")}
              disabled={exporting}
            >
              {exporting ? <LoaderCircle className="animate-spin" /> : <ArrowDownToLine />} Download
              selected
            </Button>
            <Button
              type="button"
              size="sm"
              className="download-collection"
              onClick={() => requestDownload("collection")}
              disabled={exporting || products.length === 0}
            >
              {exporting ? <LoaderCircle className="animate-spin" /> : <ArrowDownToLine />} Download
              collection
            </Button>
          </div>
        </div>
      )}

      {sourceMode === "shopify" &&
        selectedProductsCount === 0 &&
        ((activeCollection && products.length > 0) || selectedCollections.length > 0) && (
          <div className="download-nudge">
            {exporting ? (
              <div className="export-progress" role="status" aria-live="polite">
                <LoaderCircle className="animate-spin" />
                <div className="export-progress-copy">
                  <span>{progress?.label ?? "Preparing download…"}</span>
                  <span>{formatProgressDetails(progress)}</span>
                </div>
                <span>{progressPercent}</span>
              </div>
            ) : isCleanModeActive(cleanOptions) ? (
              <span>
                <ShieldCheck aria-hidden="true" />{" "}
                {(cleanOptions.imageNamePrefix !== undefined
                  ? cleanOptions.imageNamePrefix.trim() || "Dynamic"
                  : cleanOptions.brandName?.trim() || "Brand") + " "}
                Clean A–Z · {(cleanOptions.outputFormat ?? "original").toUpperCase()}
                {cleanOptions.maxDimension ? ` ≤${cleanOptions.maxDimension}px` : ""}
              </span>
            ) : (
              <span>
                <Video aria-hidden="true" /> Product photos and available HD video
              </span>
            )}
            {bulkSelectionStatus && (
              <span className="bulk-selection-status" role="status">
                {bulkSelectionStatus}
              </span>
            )}
            <div className="dock-actions">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void selectAllProductsFromCollections()}
                disabled={exporting || selectingAllProducts || productSelectionTargets.length === 0}
              >
                {selectingAllProducts ? <LoaderCircle className="animate-spin" /> : <CheckCheck />}
                {selectingAllProducts ? "Selecting…" : "Select all products"}
              </Button>
              <CleanExportControl
                options={cleanOptions}
                onChange={updateCleanOptions}
                disabled={exporting}
              />
              {exporting && (
                <Button type="button" variant="ghost" size="sm" onClick={cancelExport}>
                  <X /> Cancel
                </Button>
              )}
              {activeCollection && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="download-current"
                  onClick={() => requestDownload("collection")}
                  disabled={exporting}
                >
                  {exporting ? <LoaderCircle className="animate-spin" /> : <ArrowDownToLine />}{" "}
                  Download collection
                </Button>
              )}
              {selectedCollections.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  className="download-collection"
                  onClick={() => requestDownload("checked-collections")}
                  disabled={exporting || selectingAllProducts}
                >
                  {exporting ? <LoaderCircle className="animate-spin" /> : <ArrowDownToLine />}{" "}
                  Download {selectedCollections.length} collection
                  {selectedCollections.length === 1 ? "" : "s"}
                </Button>
              )}
            </div>
          </div>
        )}

      {sourceMode === "weblink" && weblinkScan && weblinkAssets.length > 0 && (
        <div className="download-dock">
          <div className="dock-selection">
            <span className="dock-check">
              <Globe aria-hidden="true" />
            </span>
            {selectedWeblinkAssets.length > 0 ? (
              <>
                <strong>{selectedWeblinkAssets.length}</strong> of {weblinkAssets.length} selected
              </>
            ) : (
              <>
                <strong>{weblinkAssets.length}</strong> web media ready
              </>
            )}
          </div>
          {exporting && (
            <div className="export-progress" role="status" aria-live="polite">
              <LoaderCircle className="animate-spin" />
              <div className="export-progress-copy">
                <span>{progress?.label ?? "Downloading to folder…"}</span>
                <span>{formatProgressDetails(progress)}</span>
              </div>
              <span>{progressPercent}</span>
            </div>
          )}
          <div className="dock-actions">
            <CleanExportControl
              options={cleanOptions}
              onChange={updateCleanOptions}
              disabled={exporting}
            />
            {exporting && (
              <Button type="button" variant="outline" size="sm" onClick={cancelExport}>
                <X /> Cancel
              </Button>
            )}
            {selectedWeblinkAssets.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => requestDownload("weblink-selected")}
                disabled={exporting}
              >
                <ArrowDownToLine /> Download selected ({selectedWeblinkAssets.length})
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              className="download-collection"
              onClick={() => requestDownload("weblink-all")}
              disabled={exporting}
            >
              <ArrowDownToLine /> Download all ({weblinkAssets.length})
            </Button>
          </div>
        </div>
      )}

      {weblinkPreviewAsset && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${weblinkPreviewAsset.filename}`}
          onClick={() => setWeblinkPreviewAsset(null)}
        >
          <div className="preview-modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="preview-modal-head">
              <div>
                <div className="eyebrow">{weblinkPreviewAsset.sourceTag}</div>
                <h2>{weblinkPreviewAsset.filename}</h2>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Close media preview"
                onClick={() => setWeblinkPreviewAsset(null)}
              >
                <X />
              </Button>
            </div>
            <div className="preview-media-item">
              {weblinkPreviewAsset.kind === "video" ? (
                <video controls preload="metadata" src={weblinkPreviewAsset.url} />
              ) : (
                <img src={weblinkPreviewAsset.url} alt={weblinkPreviewAsset.filename} />
              )}
              <span>{weblinkPreviewAsset.url}</span>
            </div>
          </div>
        </div>
      )}

      <FolderNameModal
        open={Boolean(folderPrompt)}
        defaultFolderName={folderPrompt?.defaultFolderName ?? "studio-export"}
        description={folderPrompt?.description ?? "Enter a folder name before download starts."}
        confirmLabel="Start Download"
        onConfirm={(payload) => void handleConfirmFolderPrompt(payload)}
        onCancel={() => setFolderPrompt(null)}
      />
    </AppShell>
  );
}
