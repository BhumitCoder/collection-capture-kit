import { LockKeyhole, ShieldCheck, SlidersHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ImageFrameMode, ImageOutputFormat } from "@/lib/image-forensics";
import { slugifySeo } from "@/lib/seo-kit";
import {
  DEFAULT_SEO_CLEAN_OPTIONS,
  FULL_CLEAN_OPTIONS,
  NO_CLEAN_OPTIONS,
  resolveFilenameMode,
  type ArchiveCleanOptions,
  type ArchiveFilenameMode,
  type ExportProgress,
  type ExportResult,
} from "@/lib/shopify-storefront";

const EXPORT_PREFS_STORAGE_KEY = "studio-vault-export-prefs";

export function getInitialCleanOptions(): ArchiveCleanOptions {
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

export function persistCleanPrefs(options: ArchiveCleanOptions): void {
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

export function isCleanModeActive(options: ArchiveCleanOptions): boolean {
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

export function formatExportNotice(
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
      `${result.cleanedImages} media file${result.cleanedImages === 1 ? "" : "s"} scrubbed A–Z${formatNote}`,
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

export function formatProgressBytes(bytes: number): string {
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

export function formatProgressDetails(progress: ExportProgress | null): string {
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

export function CleanExportControl({ options, onChange, disabled }: CleanExportControlProps) {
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
              Scrubs every image &amp; video locally, applies your dynamic starting filename, and
              generates optional SEO &amp; Ad metadata.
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
                <strong>Image &amp; video metadata, signatures &amp; history (A–Z)</strong>
                <small>
                  Re-encodes every photo and scrubs video containers locally to wipe EXIF, XMP,
                  IPTC, GPS, camera/device, dates, editing history, C2PA signatures &amp; SHA-256.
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
                  Omits source <code>manifest.json</code> &amp; <code>product.json</code> and sets
                  current ZIP file timestamps.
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
