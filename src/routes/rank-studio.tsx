import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  Check,
  Copy,
  FileCode2,
  Flame,
  Globe,
  Image as ImageIcon,
  LoaderCircle,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
} from "lucide-react";

import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  buildProductAdKitRecord,
  detectJewelryAttributes,
  formatCreativeSubline,
} from "@/lib/ad-growth-kit";
import { recordExportJob } from "@/lib/export-jobs";
import {
  analyzeImage,
  downloadImage,
  fetchImageForInspection,
  formatBytes,
  injectCleanBrandOwnership,
  renderLuxuryAdCreative,
  sanitizeImageBytes,
  type LuxuryAdCreativeVariant,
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
  scoreImageRankAndViral,
  slugifySeo,
  stripSourceBrandText,
} from "@/lib/seo-kit";
import { fetchProductDetail, getProductAssets } from "@/lib/shopify-storefront";
import {
  detectVideoFormat,
  stripVideoContainerMetadata,
  videoMimeTypeFromFormat,
} from "@/lib/video-forensics";

async function captureVideoPosterJpegBytes(
  videoBytes: Uint8Array,
  mimeType: string,
): Promise<Uint8Array | null> {
  if (typeof document === "undefined" || typeof HTMLVideoElement === "undefined") return null;
  const copy = new Uint8Array(videoBytes.byteLength);
  copy.set(videoBytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type: mimeType || "video/mp4" }));
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Video poster timeout")), 3500);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Video load failed"));
      };
    });
    const w = video.videoWidth || 0;
    const h = video.videoHeight || 0;
    if (w <= 0 || h <= 0) return null;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.9));
    c.width = 0;
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
    video.removeAttribute("src");
  }
}

export type RankStudioSearchParams = {
  url?: string | undefined;
  name?: string | undefined;
  store?: string | undefined;
  handle?: string | undefined;
};

export const Route = createFileRoute("/rank-studio")({
  validateSearch: (search: Record<string, unknown>): RankStudioSearchParams => ({
    url:
      typeof search["url"] === "string" && search["url"].trim() ? search["url"].trim() : undefined,
    name:
      typeof search["name"] === "string" && search["name"].trim()
        ? search["name"].trim()
        : undefined,
    store:
      typeof search["store"] === "string" && search["store"].trim()
        ? search["store"].trim()
        : undefined,
    handle:
      typeof search["handle"] === "string" && search["handle"].trim()
        ? search["handle"].trim()
        : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Viral & Instant Rank Studio | Studio Vault" },
      {
        name: "description",
        content:
          "Optimize images for Google Images instant rank, WebP LCP speed, JSON-LD ImageObject schemas, XML sitemaps, Pinterest 2:3 Pins, and Reels viral hooks.",
      },
    ],
  }),
  component: RankStudioPage,
});

type CreativeOutputMap = Partial<
  Record<LuxuryAdCreativeVariant, { url: string; bytes: Uint8Array; mimeType: string }>
>;

function RankStudioPage() {
  const search = Route.useSearch();

  const [brandName, setBrandName] = useState(DEFAULT_BRAND_SEO.brandName);
  const [brandDomain, setBrandDomain] = useState(DEFAULT_BRAND_SEO.brandDomain);
  const [startingPrefix, setStartingPrefix] = useState("");
  const [productTitle, setProductTitle] = useState(
    search.name || "1.5ct Oval Lab-Grown Diamond Hidden Halo Ring in 18k Gold",
  );
  const [productType, setProductType] = useState("Engagement Ring");
  const [description, setDescription] = useState("");
  const [priceUsd, setPriceUsd] = useState("2450");
  const [sourceUrlInput, setSourceUrlInput] = useState(search.url ?? "");
  const [maxDimension, setMaxDimension] = useState<number>(1600);
  const [injectOwnership, setInjectOwnership] = useState(true);

  const [sourceImageBytes, setSourceImageBytes] = useState<Uint8Array | null>(null);
  const [sourceMime, setSourceMime] = useState("image/jpeg");
  const [sourcePreviewUrl, setSourcePreviewUrl] = useState("");
  const [sourceTagCount, setSourceTagCount] = useState<number>(0);
  const [sourceWidth, setSourceWidth] = useState<number | undefined>(undefined);

  const [optimizedWebp, setOptimizedWebp] = useState<{
    bytes: Uint8Array;
    mimeType: string;
    url: string;
  } | null>(null);
  const [creatives, setCreatives] = useState<CreativeOutputMap>({});
  const [loadingAsset, setLoadingAsset] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadedParamRef = useRef("");

  useEffect(() => {
    return () => {
      if (sourcePreviewUrl) URL.revokeObjectURL(sourcePreviewUrl);
      if (optimizedWebp?.url) URL.revokeObjectURL(optimizedWebp.url);
      Object.values(creatives).forEach((item) => {
        if (item?.url) URL.revokeObjectURL(item.url);
      });
    };
    // Cleanup handled cleanly on unmount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cleanBrand = normalizeBrandName(brandName);
  const cleanDomain = normalizeBrandDomain(brandDomain);
  const cleanTitle = useMemo(
    () => stripSourceBrandText(productTitle, undefined, search.store),
    [productTitle, search.store],
  );
  const seoHandle = useMemo(() => slugifySeo(cleanTitle, 52), [cleanTitle]);
  const effectivePrefix = useMemo(() => {
    const custom = slugifySeo(startingPrefix, 28);
    if (startingPrefix.trim()) return custom;
    return slugifySeo(cleanBrand, 24);
  }, [cleanBrand, startingPrefix]);

  const detectedVideoFmt = useMemo(
    () => (sourceImageBytes ? detectVideoFormat(sourceImageBytes, sourceMime) : ""),
    [sourceImageBytes, sourceMime],
  );
  const isSourceVideo = Boolean(detectedVideoFmt || sourceMime.toLowerCase().startsWith("video/"));
  const targetExt = isSourceVideo
    ? detectedVideoFmt === "MOV"
      ? "mov"
      : detectedVideoFmt === "WebM"
        ? "webm"
        : detectedVideoFmt === "MKV"
          ? "mkv"
          : detectedVideoFmt === "AVI"
            ? "avi"
            : detectedVideoFmt === "M4V"
              ? "m4v"
              : "mp4"
    : "webp";
  const targetFilename = `${effectivePrefix ? `${effectivePrefix}-` : ""}${seoHandle}-01.${targetExt}`;

  const seoRecord = useMemo(() => {
    const parsedPrice = Number.parseFloat(priceUsd);
    const priceCents =
      Number.isFinite(parsedPrice) && parsedPrice > 0 ? Math.round(parsedPrice * 100) : null;
    return buildProductSeoRecord({
      rawTitle: cleanTitle,
      rawProductType: productType,
      priceCents,
      folder: seoHandle,
      seoHandle,
      imagePaths: [`images/${targetFilename}`],
      brand: { brandName: cleanBrand, brandDomain: cleanDomain },
    });
  }, [cleanBrand, cleanDomain, cleanTitle, priceUsd, productType, seoHandle, targetFilename]);

  const adKitRecord = useMemo(
    () =>
      buildProductAdKitRecord({
        rawTitle: cleanTitle,
        rawProductType: productType,
        rawDescription: description,
        folder: seoHandle,
        seoHandle,
        primaryImageFile: `images/${targetFilename}`,
        metaFeedCreative: `ad-creatives/${seoHandle}-meta-feed-4x5.webp`,
        storyCreative: `ad-creatives/${seoHandle}-story-9x16.webp`,
        pinterestCreative: `ad-creatives/${seoHandle}-pinterest-2x3.webp`,
        brand: { brandName: cleanBrand, brandDomain: cleanDomain },
      }),
    [cleanBrand, cleanDomain, cleanTitle, description, productType, seoHandle, targetFilename],
  );

  const activeBytesSize = optimizedWebp?.bytes.byteLength ?? sourceImageBytes?.byteLength ?? 0;
  const activeFormat = optimizedWebp
    ? isSourceVideo
      ? detectedVideoFmt || "MP4"
      : "WebP"
    : sourceMime.split("/")[1]?.toUpperCase() || "JPEG";
  const activeMetadataCount = optimizedWebp
    ? isSourceVideo
      ? 0
      : injectOwnership
        ? 2
        : 0
    : sourceTagCount;

  const rankAudit = useMemo(
    () =>
      scoreImageRankAndViral({
        filename: targetFilename,
        format: activeFormat,
        bytesSize: activeBytesSize > 0 ? activeBytesSize : 140_000,
        width: sourceWidth,
        metadataTagsCount: activeMetadataCount,
        altText: seoRecord.images[0]?.alt ?? "",
        hasSchema: true,
        hasMultiAspectCreatives: Object.keys(creatives).length >= 4 || Boolean(sourceImageBytes),
      }),
    [
      activeBytesSize,
      activeFormat,
      activeMetadataCount,
      creatives,
      seoRecord.images,
      sourceImageBytes,
      sourceWidth,
      targetFilename,
    ],
  );

  const shopifyHeadSnippet = useMemo(
    () =>
      buildShopifyHeadSnippet(seoRecord, {
        brandName: cleanBrand,
        brandDomain: cleanDomain,
      }),
    [cleanBrand, cleanDomain, seoRecord],
  );

  const indexNowPayload = useMemo(
    () =>
      buildIndexNowPayload([seoRecord], {
        brandName: cleanBrand,
        brandDomain: cleanDomain,
      }),
    [cleanBrand, cleanDomain, seoRecord],
  );

  const loadBlobIntoStudio = async (blob: Blob, labelName: string) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const preview = URL.createObjectURL(blob);
    setSourcePreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return preview;
    });
    setSourceImageBytes(bytes);
    setSourceMime(blob.type || "image/jpeg");

    try {
      const audit = await analyzeImage(blob, labelName);
      if (audit.thumbnail) URL.revokeObjectURL(audit.thumbnail);
      setSourceTagCount(audit.totalTagsCount);
      const widthMatch = audit.dimensions?.match(/^(\d+)\s*[x×]/i);
      setSourceWidth(widthMatch ? Number.parseInt(widthMatch[1] ?? "", 10) : undefined);
    } catch {
      setSourceTagCount(0);
      setSourceWidth(undefined);
    }
  };

  const generateOptimizedAssets = async (
    bytes: Uint8Array,
    mime: string,
    titleVal: string,
    descVal: string,
    typeVal: string,
  ) => {
    setRendering(true);
    try {
      const vidFmt = detectVideoFormat(bytes, mime);
      const isVideoInput = Boolean(vidFmt || mime.toLowerCase().startsWith("video/"));
      let posterSourceBytes = bytes;
      let posterMime = mime;

      if (isVideoInput) {
        const cleanVideoBytes = stripVideoContainerMetadata(bytes, mime);
        const outVideoMime = vidFmt ? videoMimeTypeFromFormat(vidFmt, mime) : mime || "video/mp4";
        const videoCopy = new Uint8Array(cleanVideoBytes.byteLength);
        videoCopy.set(cleanVideoBytes);
        const videoUrl = URL.createObjectURL(new Blob([videoCopy.buffer], { type: outVideoMime }));
        setOptimizedWebp((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return { bytes: cleanVideoBytes, mimeType: outVideoMime, url: videoUrl };
        });

        const posterBytes = await captureVideoPosterJpegBytes(cleanVideoBytes, outVideoMime);
        if (!posterBytes) {
          setCreatives({});
          return;
        }
        posterSourceBytes = posterBytes;
        posterMime = "image/jpeg";
      } else {
        const sanitized = await sanitizeImageBytes(bytes, mime, {
          outputFormat: "webp",
          maxDimension,
          frameMode: "original",
        });
        const finalBytes = injectOwnership
          ? injectCleanBrandOwnership(sanitized.bytes, sanitized.mimeType, {
              title: titleVal,
              description: `${titleVal} — ${cleanBrand}`,
              brandName: cleanBrand,
              copyright: `© ${new Date().getFullYear()} ${cleanBrand}`,
              url: `https://${cleanDomain}/products/${slugifySeo(titleVal, 52)}`,
            })
          : sanitized.bytes;
        const webpCopy = new Uint8Array(finalBytes.byteLength);
        webpCopy.set(finalBytes);
        const webpUrl = URL.createObjectURL(
          new Blob([webpCopy.buffer], { type: sanitized.mimeType }),
        );
        setOptimizedWebp((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return { bytes: finalBytes, mimeType: sanitized.mimeType, url: webpUrl };
        });
      }

      const attrs = detectJewelryAttributes(titleVal, typeVal, descVal);
      const subline = formatCreativeSubline(attrs);
      const variants: LuxuryAdCreativeVariant[] = [
        "shopping-1x1",
        "discover-16x9",
        "og-1200x630",
        "meta-feed-4x5",
        "pinterest-2x3",
        "story-whatsapp-9x16",
      ];
      const nextCreatives: CreativeOutputMap = {};
      for (const variant of variants) {
        const rendered = await renderLuxuryAdCreative(posterSourceBytes, posterMime, {
          variant,
          brandName: cleanBrand,
          brandDomain: cleanDomain,
          productTitle: titleVal,
          subline,
          outputFormat: "webp",
        });
        if (rendered) {
          const copy = new Uint8Array(rendered.bytes.byteLength);
          copy.set(rendered.bytes);
          nextCreatives[variant] = {
            bytes: rendered.bytes,
            mimeType: rendered.mimeType,
            url: URL.createObjectURL(new Blob([copy.buffer], { type: rendered.mimeType })),
          };
        }
      }
      setCreatives((prev) => {
        Object.values(prev).forEach((item) => {
          if (item?.url) URL.revokeObjectURL(item.url);
        });
        return nextCreatives;
      });
    } finally {
      setRendering(false);
    }
  };

  const handleLoadFromUrl = async (targetUrl: string) => {
    setLoadingAsset(true);
    setError("");
    try {
      const fetched = await fetchImageForInspection(targetUrl);
      await loadBlobIntoStudio(fetched.blob, fetched.filename);
      const bytes = new Uint8Array(await fetched.blob.arrayBuffer());
      await generateOptimizedAssets(
        bytes,
        fetched.blob.type || "image/jpeg",
        cleanTitle,
        description,
        productType,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load image URL.");
    } finally {
      setLoadingAsset(false);
    }
  };

  useEffect(() => {
    const key = `${search.store ?? ""}|${search.handle ?? ""}|${search.url ?? ""}`;
    if (!key.replace(/\|/g, "") || loadedParamRef.current === key) return;
    loadedParamRef.current = key;

    const loadInitial = async () => {
      if (search.store && search.handle) {
        setLoadingAsset(true);
        setError("");
        try {
          const detail = await fetchProductDetail(search.store, search.handle);
          const strippedTitle = stripSourceBrandText(detail.title, detail.vendor, search.store);
          setProductTitle(strippedTitle);
          setProductType(detail.type ?? detail.product_type ?? "Fine Jewelry");
          setDescription(detail.description ?? "");
          if (detail.price && detail.price > 0) {
            setPriceUsd((detail.price / 100).toFixed(2));
          }
          const firstImage = getProductAssets(detail, search.store).find(
            (asset) => asset.kind === "image",
          );
          if (firstImage) {
            setSourceUrlInput(firstImage.url);
            const fetched = await fetchImageForInspection(firstImage.url);
            await loadBlobIntoStudio(fetched.blob, fetched.filename);
            const bytes = new Uint8Array(await fetched.blob.arrayBuffer());
            await generateOptimizedAssets(
              bytes,
              fetched.blob.type || "image/jpeg",
              strippedTitle,
              detail.description ?? "",
              detail.type ?? detail.product_type ?? "Fine Jewelry",
            );
          }
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "Could not load Shopify product.");
        } finally {
          setLoadingAsset(false);
        }
      } else if (search.url) {
        await handleLoadFromUrl(search.url);
      }
    };
    void loadInitial();
    // Initial query-param load runs once per parameter tuple
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.handle, search.store, search.url]);

  const copyToClipboard = (key: string, value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(""), 1500);
    }
  };

  const downloadSitemap = () => {
    const xml = buildImageSitemapXml([seoRecord], {
      brandName: cleanBrand,
      brandDomain: cleanDomain,
    });
    downloadImage(new Blob([xml], { type: "application/xml" }), "image-sitemap.xml");
    recordExportJob({
      action: "Google Image Sitemap",
      target: cleanDomain,
      status: "succeeded",
      done: 1,
      failed: 0,
      total: 1,
    });
  };

  const downloadMerchantFeed = () => {
    const tsv = buildGoogleMerchantFeedTsv([seoRecord], {
      brandName: cleanBrand,
      brandDomain: cleanDomain,
    });
    downloadImage(
      new Blob([tsv], { type: "text/tab-separated-values" }),
      "google-merchant-feed.tsv",
    );
    recordExportJob({
      action: "Google Merchant Feed",
      target: seoRecord.title,
      status: "succeeded",
      done: 1,
      failed: 0,
      total: 1,
    });
  };

  const downloadSeoCsv = () => {
    const csv = buildSeoKitCsv([seoRecord]);
    downloadImage(new Blob([csv], { type: "text/csv" }), `${seoHandle}-seo-import.csv`);
  };

  const downloadIndexNow = () => {
    downloadImage(
      new Blob([indexNowPayload], { type: "application/json" }),
      "indexnow-payload.json",
    );
  };

  return (
    <AppShell
      activeSection="rank-studio"
      breadcrumbGroup="Growth & SEO"
      breadcrumbPage="Viral & Instant Rank Studio"
      statusText={`Score ${rankAudit.score}/100 · ${rankAudit.grade}`}
    >
      <div className="dashboard-page">
        <div className="dashboard-page-head">
          <div>
            <h1>Viral &amp; Google Instant-Rank Studio</h1>
            <p>
              Generate Google Images JSON-LD, XML Image Sitemap, Merchant Center feeds, fast WebP
              LCP assets, Pinterest 2:3 Pins, and Reels/Shorts viral hook scripts.
            </p>
          </div>
          <div className="dashboard-head-actions">
            <input
              ref={fileInputRef}
              className="sr-only"
              type="file"
              accept="image/*,video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi,.3gp"
              aria-label="Upload product photo or video for rank optimization"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) {
                  void (async () => {
                    setLoadingAsset(true);
                    try {
                      await loadBlobIntoStudio(file, file.name);
                      const bytes = new Uint8Array(await file.arrayBuffer());
                      await generateOptimizedAssets(
                        bytes,
                        file.type || "image/jpeg",
                        cleanTitle,
                        description,
                        productType,
                      );
                    } finally {
                      setLoadingAsset(false);
                    }
                  })();
                }
                event.currentTarget.value = "";
              }}
            />
            <Button onClick={() => fileInputRef.current?.click()} disabled={loadingAsset}>
              <Upload /> Upload photo / video
            </Button>
            {sourceImageBytes && (
              <Button
                variant="outline"
                onClick={() =>
                  void generateOptimizedAssets(
                    sourceImageBytes,
                    sourceMime,
                    cleanTitle,
                    description,
                    productType,
                  )
                }
                disabled={rendering}
              >
                {rendering ? <LoaderCircle className="animate-spin" /> : <Sparkles />} Re-render all
              </Button>
            )}
            <Button variant="outline" onClick={downloadSitemap}>
              <FileCode2 /> image-sitemap.xml
            </Button>
            <Button variant="outline" onClick={downloadMerchantFeed}>
              <ArrowDownToLine /> Merchant TSV
            </Button>
            <Button variant="outline" onClick={downloadIndexNow}>
              <ArrowDownToLine /> IndexNow JSON
            </Button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">
              <span
                className={`kpi-dot ${rankAudit.score >= 85 ? "kpi-dot-green" : "kpi-dot-amber"}`}
              />
              <span>Rank &amp; Viral Score</span>
            </div>
            <div
              className={`kpi-value ${rankAudit.score >= 85 ? "kpi-value-green" : "kpi-value-amber"}`}
            >
              {rankAudit.score}/100
            </div>
            <div className={`kpi-bar ${rankAudit.score >= 85 ? "kpi-bar-green" : "kpi-bar-amber"}`}>
              <span style={{ width: `${rankAudit.score}%` }} />
            </div>
            <div className="kpi-foot">{rankAudit.grade}</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-blue" />
              <span>WebP LCP Size</span>
            </div>
            <div className="kpi-value kpi-value-blue">
              {activeBytesSize > 0 ? formatBytes(activeBytesSize) : "—"}
            </div>
            <div className="kpi-bar kpi-bar-blue">
              <span
                style={{
                  width: activeBytesSize > 0 && activeBytesSize <= 220 * 1024 ? "100%" : "45%",
                }}
              />
            </div>
            <div className="kpi-foot">Target: &lt;= 220 KB for fast LCP</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-green" />
              <span>Multi-Ratio Cards</span>
            </div>
            <div className="kpi-value kpi-value-green">{Object.keys(creatives).length}/6</div>
            <div className="kpi-bar kpi-bar-green">
              <span style={{ width: `${(Object.keys(creatives).length / 6) * 100}%` }} />
            </div>
            <div className="kpi-foot">1:1, 16:9 Discover, OG, 4:5, 2:3, 9:16</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span className="kpi-dot kpi-dot-slate" />
              <span>Source Footprint</span>
            </div>
            <div className="kpi-value">{activeMetadataCount} tags</div>
            <div className="kpi-bar">
              <span style={{ width: activeMetadataCount <= 5 ? "100%" : "30%" }} />
            </div>
            <div className="kpi-foot">
              {injectOwnership ? "Brand copyright only" : "Zero embedded tags"}
            </div>
          </div>
        </div>

        {/* Config + URL Fetch */}
        <section className="saas-card rank-config-card">
          <form
            className="inspector-url-form"
            style={{ marginTop: 0 }}
            onSubmit={(event) => {
              event.preventDefault();
              void handleLoadFromUrl(sourceUrlInput);
            }}
          >
            <div className="inspector-url-input-wrap">
              <Globe aria-hidden="true" />
              <Input
                type="url"
                value={sourceUrlInput}
                onChange={(e) => setSourceUrlInput(e.target.value)}
                placeholder="Fetch image or video URL for clean & Rank kit (https://cdn.shopify.com/...)"
                aria-label="Image or video URL for rank optimization"
              />
            </div>
            <Button type="submit" disabled={loadingAsset || !sourceUrlInput.trim()}>
              {loadingAsset ? <LoaderCircle className="animate-spin" /> : <Search />}
              Fetch &amp; Optimize
            </Button>
          </form>

          {error && (
            <p className="inspector-error" role="alert">
              {error}
            </p>
          )}

          <div className="rank-inputs-grid">
            <div className="folder-field">
              <label htmlFor="rank-product-title">PRODUCT TITLE (SOURCE BRAND STRIPPED)</label>
              <Input
                id="rank-product-title"
                value={productTitle}
                onChange={(e) => setProductTitle(e.target.value)}
              />
            </div>
            <div className="folder-field">
              <label htmlFor="rank-product-type">CATEGORY / TYPE</label>
              <Input
                id="rank-product-type"
                value={productType}
                onChange={(e) => setProductType(e.target.value)}
              />
            </div>
            <div className="folder-field">
              <label htmlFor="rank-brand-name">YOUR BRAND NAME</label>
              <Input
                id="rank-brand-name"
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
              />
            </div>
            <div className="folder-field">
              <label htmlFor="rank-brand-domain">YOUR STORE DOMAIN</label>
              <Input
                id="rank-brand-domain"
                value={brandDomain}
                onChange={(e) => setBrandDomain(e.target.value)}
              />
            </div>
            <div className="folder-field">
              <label htmlFor="rank-prefix">IMAGE STARTING NAME PREFIX (DYNAMIC)</label>
              <Input
                id="rank-prefix"
                value={startingPrefix}
                onChange={(e) => setStartingPrefix(e.target.value)}
                placeholder={`Default uses brand (${slugifySeo(cleanBrand, 18)})`}
              />
              <small className="folder-preview-path">
                Output: <code>{targetFilename}</code>
              </small>
            </div>
            <div className="folder-field">
              <label htmlFor="rank-price">PRICE (USD FOR SCHEMA / FEED)</label>
              <Input
                id="rank-price"
                value={priceUsd}
                onChange={(e) => setPriceUsd(e.target.value)}
              />
            </div>
          </div>

          <div className="folder-toggles">
            <label>
              <input
                type="checkbox"
                checked={injectOwnership}
                onChange={(e) => setInjectOwnership(e.target.checked)}
              />
              <span>
                Inject clean brand SEO copyright only (`© {cleanBrand}` — zero source history/GPS)
              </span>
            </label>
            <div className="clean-chips">
              {[1600, 1200, 0].map((dim) => (
                <button
                  key={dim}
                  type="button"
                  className={maxDimension === dim ? "is-selected" : ""}
                  onClick={() => setMaxDimension(dim)}
                >
                  {dim === 0 ? "Full size" : `${dim}px LCP`}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Rank Checklist + Creatives Grid */}
        <div className="rank-two-col">
          <section className="saas-card rank-checklist-card">
            <div className="saas-card-head">
              <div>
                <h2>Instant Rank Readiness Checklist</h2>
                <p>7 technical &amp; discovery signals checked per image</p>
              </div>
              <Button variant="outline" size="sm" onClick={downloadSeoCsv}>
                <ArrowDownToLine /> SEO CSV
              </Button>
            </div>
            <ul className="rank-check-list">
              {rankAudit.checks.map((check) => (
                <li key={check.id} className={check.passed ? "is-pass" : "is-warn"}>
                  <span className="rank-check-icon">
                    {check.passed ? <Check aria-hidden="true" /> : <Flame aria-hidden="true" />}
                  </span>
                  <div>
                    <strong>
                      {check.label} ({check.points}/{check.maxPoints})
                    </strong>
                    <span>{check.tip}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section className="saas-card rank-creatives-card">
            <div className="saas-card-head">
              <div>
                <h2>Clean WebP &amp; Multi-Ratio Viral Cards</h2>
                <p>Zero watermarks on WebP/1:1; calm editorial framing on Feed/Pin/Reels</p>
              </div>
              {optimizedWebp && (
                <Button
                  size="sm"
                  onClick={() => {
                    const copy = new Uint8Array(optimizedWebp.bytes.byteLength);
                    copy.set(optimizedWebp.bytes);
                    downloadImage(
                      new Blob([copy.buffer], { type: optimizedWebp.mimeType }),
                      targetFilename,
                    );
                  }}
                >
                  <ShieldCheck /> Download {targetFilename}
                </Button>
              )}
            </div>

            {!sourceImageBytes ? (
              <div className="rank-empty-box">
                <ImageIcon aria-hidden="true" />
                <p>
                  Upload a photo or video (MP4/MOV/WebM/MKV/AVI) or paste a URL above to export a
                  metadata-clean file + all 6 discovery cards (Shopping, Discover, OpenGraph, Feed,
                  Pinterest, Reels).
                </p>
              </div>
            ) : isSourceVideo && Object.keys(creatives).length === 0 ? (
              <div className="rank-empty-box">
                {sourcePreviewUrl && (
                  <video
                    src={sourcePreviewUrl}
                    controls
                    muted
                    playsInline
                    style={{ maxHeight: 220, borderRadius: 8, marginBottom: 8 }}
                  />
                )}
                <p>
                  Clean lossless video prepared ({targetFilename}) with QuickTime udta, meta, XMP
                  &amp; C2PA atoms scrubbed.
                </p>
              </div>
            ) : (
              <div className="rank-creative-grid">
                {(
                  [
                    {
                      id: "shopping-1x1",
                      title: "Google Shopping 1:1 (1500px)",
                      suffix: "shopping-1x1",
                    },
                    {
                      id: "discover-16x9",
                      title: "Google Discover 16:9 (1280×720)",
                      suffix: "discover-16x9",
                    },
                    {
                      id: "og-1200x630",
                      title: "OpenGraph Share 1200×630",
                      suffix: "og-1200x630",
                    },
                    {
                      id: "meta-feed-4x5",
                      title: "IG / Meta Feed 4:5 (1080×1350)",
                      suffix: "feed-4x5",
                    },
                    {
                      id: "pinterest-2x3",
                      title: "Pinterest Viral 2:3 (1000×1500)",
                      suffix: "pinterest-2x3",
                    },
                    {
                      id: "story-whatsapp-9x16",
                      title: "Reels / Story 9:16 (Safe-Zone)",
                      suffix: "reels-9x16",
                    },
                  ] as const
                ).map((item) => {
                  const rendered = creatives[item.id];
                  return (
                    <div key={item.id} className="rank-creative-tile">
                      {rendered ? (
                        <img src={rendered.url} alt={item.title} />
                      ) : (
                        <div className="rank-creative-placeholder">Rendering…</div>
                      )}
                      <div className="rank-creative-foot">
                        <span>{item.title}</span>
                        {rendered && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              const copy = new Uint8Array(rendered.bytes.byteLength);
                              copy.set(rendered.bytes);
                              downloadImage(
                                new Blob([copy.buffer], { type: rendered.mimeType }),
                                `${seoHandle}-${item.suffix}.webp`,
                              );
                            }}
                          >
                            <ArrowDownToLine />
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Copy-Paste SEO, Pinterest & Viral Reels Scripts */}
        <div className="rank-two-col">
          <section className="saas-card rank-copy-card">
            <div className="saas-card-head">
              <div>
                <h2>Google Search &amp; ImageObject Snippets</h2>
                <p>Clean SEO Meta tags, Alt text &amp; Structured JSON-LD</p>
              </div>
            </div>
            <div className="rank-snippet-list">
              {[
                {
                  key: "meta-title",
                  label: `Meta Title (${seoRecord.metaTitle.length}/60)`,
                  value: seoRecord.metaTitle,
                },
                {
                  key: "meta-desc",
                  label: `Meta Description (${seoRecord.metaDescription.length}/155)`,
                  value: seoRecord.metaDescription,
                },
                {
                  key: "alt-text",
                  label: "Primary Image Alt Text",
                  value: seoRecord.images[0]?.alt ?? "",
                },
                {
                  key: "shopify-head",
                  label: "Shopify <head> Snippet (max-image-preview:large + LCP + Rich Pins)",
                  value: shopifyHeadSnippet,
                },
                {
                  key: "json-ld",
                  label: "Product + Licensable ImageObject JSON-LD",
                  value: JSON.stringify(seoRecord.jsonLd, null, 2),
                },
                {
                  key: "indexnow",
                  label: "IndexNow API Payload (Bing / Yandex / ChatGPT Instant Crawl)",
                  value: indexNowPayload,
                },
              ].map((snippet) => (
                <div key={snippet.key} className="rank-snippet-item">
                  <div className="rank-snippet-head">
                    <strong>{snippet.label}</strong>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => copyToClipboard(snippet.key, snippet.value)}
                    >
                      {copiedKey === snippet.key ? <Check /> : <Copy />} Copy
                    </Button>
                  </div>
                  <pre className="rank-snippet-code">{snippet.value}</pre>
                </div>
              ))}
            </div>
          </section>

          <section className="saas-card rank-copy-card">
            <div className="saas-card-head">
              <div>
                <h2>Viral Reels Hooks, Pinterest &amp; IG Captions</h2>
                <p>Ready-to-post organic discovery copy &amp; high-intent hashtags</p>
              </div>
            </div>
            <div className="rank-snippet-list">
              {[
                {
                  key: "pin-title",
                  label: `Pinterest Pin Title · Board: ${adKitRecord.pinterestBoardSuggestion}`,
                  value: adKitRecord.pinterestPinTitle,
                },
                {
                  key: "pin-desc",
                  label: "Pinterest Pin SEO Description",
                  value: adKitRecord.pinterestPinDescription,
                },
                {
                  key: "reels-hooks",
                  label: "3 Viral Reels / Shorts Visual Hooks",
                  value: adKitRecord.reelsHookScripts.join("\n\n"),
                },
                {
                  key: "ig-caption",
                  label: "Instagram / Carousel Caption + Hashtags",
                  value: adKitRecord.instagramCaption,
                },
              ].map((snippet) => (
                <div key={snippet.key} className="rank-snippet-item">
                  <div className="rank-snippet-head">
                    <strong>{snippet.label}</strong>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => copyToClipboard(snippet.key, snippet.value)}
                    >
                      {copiedKey === snippet.key ? <Check /> : <Copy />} Copy
                    </Button>
                  </div>
                  <pre className="rank-snippet-code">{snippet.value}</pre>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
