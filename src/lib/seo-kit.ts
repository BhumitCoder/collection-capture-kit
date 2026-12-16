export type BrandSeoConfig = {
  brandName: string;
  brandDomain: string;
};

export const DEFAULT_BRAND_SEO: BrandSeoConfig = {
  brandName: "Times Jewels",
  brandDomain: "timesjewels.com",
};

export type ProductSeoRecord = {
  folder: string;
  handle: string;
  title: string;
  metaTitle: string;
  metaDescription: string;
  productType: string;
  brandName: string;
  targetUrl: string;
  priceFormatted?: string;
  images: Array<{
    filename: string;
    path: string;
    alt: string;
  }>;
  jsonLd: Record<string, unknown>;
};

export type RankAuditCheck = {
  id: string;
  label: string;
  passed: boolean;
  points: number;
  maxPoints: number;
  tip: string;
};

export type ImageRankAudit = {
  score: number;
  grade: "Instant-Rank Ready" | "Good Potential" | "Needs Optimization";
  checks: RankAuditCheck[];
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeBrandDomain(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .replace(/[^a-z0-9.-]/g, "");
  return cleaned || DEFAULT_BRAND_SEO.brandDomain;
}

export function normalizeBrandName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  return cleaned || DEFAULT_BRAND_SEO.brandName;
}

export function slugifySeo(value: string, maxLength = 64): string {
  const normalized = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!normalized) return "fine-jewelry";
  if (normalized.length <= maxLength) return normalized;
  const sliced = normalized.slice(0, maxLength);
  const lastHyphen = sliced.lastIndexOf("-");
  return (lastHyphen > 20 ? sliced.slice(0, lastHyphen) : sliced).replace(/-+$/g, "");
}

function extractStoreBrandTokens(storeOrigin?: string): string[] {
  if (!storeOrigin) return [];
  try {
    const hostname = new URL(storeOrigin).hostname.toLowerCase().replace(/^www\./, "");
    const primary = hostname.split(".")[0] ?? "";
    const tokens = [hostname];
    if (primary.length >= 3 && primary !== "myshopify" && primary !== "shop") {
      tokens.push(primary);
    }
    return tokens;
  } catch {
    return [];
  }
}

export function stripSourceBrandText(
  text: string,
  sourceVendor?: string | null,
  storeOrigin?: string,
): string {
  let result = text.replace(/https?:\/\/\S+/gi, " ").trim();
  const removals: string[] = [];

  if (sourceVendor && sourceVendor.trim().length >= 2) {
    removals.push(sourceVendor.trim());
  }
  removals.push(...extractStoreBrandTokens(storeOrigin));
  removals.sort((a, b) => b.length - a.length);

  for (const token of removals) {
    const pattern = new RegExp(`\\b${escapeRegExp(token)}\\b`, "gi");
    result = result.replace(pattern, " ");
  }

  result = result
    .replace(/\s*[|–—-]\s*(?=[|–—-]|$)/g, " ")
    .replace(/^\s*[|–—:-]+\s*/, "")
    .replace(/\s*[|–—:-]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

  return result || "Fine Diamond Jewelry Piece";
}

function truncateAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > Math.floor(maxLength * 0.55) ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[,;:\-–—\s]+$/, "")}…`;
}

export function buildSeoMetaTitle(cleanTitle: string, brandName: string): string {
  const brand = normalizeBrandName(brandName);
  const suffix = ` | ${brand}`;
  const full = `${cleanTitle}${suffix}`;
  if (full.length <= 60) return full;
  const allowedTitleLen = Math.max(24, 60 - suffix.length);
  return `${truncateAtWord(cleanTitle, allowedTitleLen)}${suffix}`;
}

export function buildSeoMetaDescription(
  cleanTitle: string,
  productType: string | null | undefined,
  brandName: string,
): string {
  const brand = normalizeBrandName(brandName);
  const category = productType?.trim();
  const intro =
    category && !cleanTitle.toLowerCase().includes(category.toLowerCase())
      ? `Discover the ${cleanTitle} (${category}) at ${brand}.`
      : `Discover the ${cleanTitle} at ${brand}.`;
  const closing = "Crafted in fine gold & platinum with certified brilliance and insured delivery.";
  const combined = `${intro} ${closing}`;
  if (combined.length <= 155) return combined;
  return truncateAtWord(
    `Shop the ${cleanTitle} at ${brand}. Fine jewelry crafted with certified brilliance, precision setting & insured delivery.`,
    155,
  );
}

const IMAGE_ANGLE_LABELS = [
  "primary studio view",
  "side profile & setting detail",
  "alternate angle view",
  "close-up craft detail",
  "gallery view",
];

export function buildImageAltText(cleanTitle: string, brandName: string, index: number): string {
  const brand = normalizeBrandName(brandName);
  const angle = IMAGE_ANGLE_LABELS[index] ?? `detail view ${index + 1}`;
  return `${cleanTitle} — ${angle} | ${brand}`;
}

export function buildProductSeoRecord(params: {
  rawTitle: string;
  rawProductType?: string | null | undefined;
  sourceVendor?: string | null | undefined;
  storeOrigin?: string | undefined;
  priceCents?: number | null | undefined;
  folder: string;
  seoHandle: string;
  imagePaths: string[];
  brand: BrandSeoConfig;
}): ProductSeoRecord {
  const brandName = normalizeBrandName(params.brand.brandName);
  const brandDomain = normalizeBrandDomain(params.brand.brandDomain);
  const cleanTitle = stripSourceBrandText(params.rawTitle, params.sourceVendor, params.storeOrigin);
  const cleanType = params.rawProductType
    ? stripSourceBrandText(params.rawProductType, params.sourceVendor, params.storeOrigin)
    : "Fine Jewelry";
  const handle = slugifySeo(params.seoHandle || cleanTitle, 64);
  const targetUrl = `https://${brandDomain}/products/${handle}`;
  const metaTitle = buildSeoMetaTitle(cleanTitle, brandName);
  const metaDescription = buildSeoMetaDescription(cleanTitle, cleanType, brandName);

  const images = params.imagePaths.map((relativePath, index) => {
    const filename = relativePath.split("/").pop() ?? relativePath;
    return {
      filename,
      path: relativePath,
      alt: buildImageAltText(cleanTitle, brandName, index),
    };
  });

  const currentYear = new Date().getFullYear();
  const offers: Record<string, unknown> = {
    "@type": "Offer",
    url: targetUrl,
    priceCurrency: "USD",
    availability: "https://schema.org/InStock",
    itemCondition: "https://schema.org/NewCondition",
    priceValidUntil: `${currentYear + 1}-12-31`,
    seller: {
      "@type": "Organization",
      name: brandName,
      url: `https://${brandDomain}`,
    },
    shippingDetails: {
      "@type": "OfferShippingDetails",
      shippingRate: {
        "@type": "MonetaryAmount",
        value: "0",
        currency: "USD",
      },
      shippingDestination: {
        "@type": "DefinedRegion",
        addressCountry: "US",
      },
    },
    hasMerchantReturnPolicy: {
      "@type": "MerchantReturnPolicy",
      applicableCountry: "US",
      returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
      merchantReturnDays: 30,
      returnMethod: "https://schema.org/ReturnByMail",
      returnFees: "https://schema.org/FreeReturn",
    },
  };
  let priceFormatted: string | undefined;
  if (
    typeof params.priceCents === "number" &&
    Number.isFinite(params.priceCents) &&
    params.priceCents > 0
  ) {
    priceFormatted = (params.priceCents / 100).toFixed(2);
    offers["price"] = priceFormatted;
  }

  const imageObjects = images.map((img, index) => ({
    "@type": "ImageObject",
    contentUrl: `https://${brandDomain}/images/${img.filename}`,
    url: `https://${brandDomain}/images/${img.filename}`,
    name: `${cleanTitle} — View ${index + 1}`,
    caption: img.alt,
    representativeOfPage: index === 0,
    creator: {
      "@type": "Organization",
      name: brandName,
    },
    creditText: brandName,
    copyrightNotice: `© ${currentYear} ${brandName}`,
    license: `https://${brandDomain}/pages/image-license`,
    acquireLicensePage: targetUrl,
  }));

  const jsonLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: cleanTitle,
    description: metaDescription,
    category: cleanType,
    brand: {
      "@type": "Brand",
      name: brandName,
    },
    url: targetUrl,
    image: imageObjects,
    offers,
  };

  return {
    folder: params.folder,
    handle,
    title: cleanTitle,
    metaTitle,
    metaDescription,
    productType: cleanType,
    brandName,
    targetUrl,
    ...(priceFormatted ? { priceFormatted } : {}),
    images,
    jsonLd,
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function buildSeoKitCsv(records: ProductSeoRecord[]): string {
  const headers = [
    "Folder",
    "Handle",
    "SEO Title",
    "Meta Title (<=60)",
    "Meta Description (<=155)",
    "Product Type",
    "Brand",
    "Image Files",
    "Image Alt Texts",
    "Target Product URL",
    "JSON-LD Schema",
  ];

  const rows = records.map((record) =>
    [
      record.folder,
      record.handle,
      record.title,
      record.metaTitle,
      record.metaDescription,
      record.productType,
      record.brandName,
      record.images.map((img) => img.filename).join(" | "),
      record.images.map((img) => img.alt).join(" | "),
      record.targetUrl,
      JSON.stringify(record.jsonLd),
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  // Prefix with UTF-8 BOM so Excel and Google Sheets open Unicode punctuation cleanly.
  return `\uFEFF${[headers.map(escapeCsvCell).join(","), ...rows].join("\r\n")}\r\n`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildImageSitemapXml(records: ProductSeoRecord[], brand: BrandSeoConfig): string {
  const brandDomain = normalizeBrandDomain(brand.brandDomain);
  const urlEntries = records.map((record) => {
    // Emit spec-compliant <image:loc> nodes (caption/title/license tags are deprecated by Google).
    const imageNodes = record.images
      .slice(0, 1000)
      .map(
        (img) =>
          `    <image:image>\n` +
          `      <image:loc>${escapeXml(`https://${brandDomain}/images/${img.filename}`)}</image:loc>\n` +
          `    </image:image>`,
      )
      .join("\n");
    return (
      `  <url>\n` +
      `    <loc>${escapeXml(record.targetUrl)}</loc>\n` +
      `${imageNodes ? `${imageNodes}\n` : ""}` +
      `  </url>`
    );
  });

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n` +
    `        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n` +
    `${urlEntries.join("\n")}\n` +
    `</urlset>\n`
  );
}

export function buildGoogleMerchantFeedTsv(
  records: ProductSeoRecord[],
  brand: BrandSeoConfig,
): string {
  const brandName = normalizeBrandName(brand.brandName);
  const brandDomain = normalizeBrandDomain(brand.brandDomain);
  const headers = [
    "id",
    "title",
    "description",
    "link",
    "image_link",
    "additional_image_link",
    "lifestyle_image_link",
    "availability",
    "price",
    "brand",
    "condition",
    "product_type",
    "google_product_category",
    "identifier_exists",
  ];
  const sanitizeTab = (val: string) => val.replace(/[\t\r\n]+/g, " ").trim();

  const rows = records.map((record) => {
    const primaryImg = record.images[0]
      ? `https://${brandDomain}/images/${record.images[0].filename}`
      : "";
    const extraImgs = record.images
      .slice(1, 11)
      .map((img) => `https://${brandDomain}/images/${img.filename}`)
      .join(",");
    const lifestyleImg = record.images[1]
      ? `https://${brandDomain}/images/${record.images[1].filename}`
      : "";
    return [
      record.handle,
      record.title,
      record.metaDescription,
      record.targetUrl,
      primaryImg,
      extraImgs,
      lifestyleImg,
      "in_stock",
      record.priceFormatted ? `${record.priceFormatted} USD` : "",
      brandName,
      "new",
      record.productType,
      "Apparel & Accessories > Jewelry",
      "no",
    ]
      .map(sanitizeTab)
      .join("\t");
  });

  return `${[headers.join("\t"), ...rows].join("\r\n")}\r\n`;
}

export function buildShopifyHeadSnippet(record: ProductSeoRecord, brand: BrandSeoConfig): string {
  const brandDomain = normalizeBrandDomain(brand.brandDomain);
  const primaryFilename = record.images[0]?.filename ?? `${record.handle}-01.webp`;
  const heroUrl = `https://${brandDomain}/images/${primaryFilename}`;
  const ogUrl = `https://${brandDomain}/images/${record.handle}-og-1200x630.webp`;
  const escapedTitle = escapeXml(record.metaTitle);
  const escapedDesc = escapeXml(record.metaDescription);
  const escapedAlt = escapeXml(record.images[0]?.alt ?? record.title);

  return [
    `<!-- Instant-Rank <head> Directives (Google Discover + LCP + Rich Pins + OpenGraph) -->`,
    `<meta name="robots" content="max-image-preview:large" />`,
    `<link rel="preload" as="image" href="${escapeXml(heroUrl)}" fetchpriority="high" />`,
    `<meta property="og:type" content="product" />`,
    `<meta property="og:title" content="${escapedTitle}" />`,
    `<meta property="og:description" content="${escapedDesc}" />`,
    `<meta property="og:url" content="${escapeXml(record.targetUrl)}" />`,
    `<meta property="og:image" content="${escapeXml(ogUrl)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${escapedAlt}" />`,
    record.priceFormatted
      ? `<meta property="product:price:amount" content="${escapeXml(record.priceFormatted)}" />\n<meta property="product:price:currency" content="USD" />`
      : "",
    `<meta property="product:availability" content="instock" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:image" content="${escapeXml(ogUrl)}" />`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildIndexNowPayload(
  records: ProductSeoRecord[],
  brand: BrandSeoConfig,
  indexNowKey = "replace-with-8-to-128-char-indexnow-key",
): string {
  const brandDomain = normalizeBrandDomain(brand.brandDomain);
  const cleanKey = indexNowKey.trim() || "replace-with-8-to-128-char-indexnow-key";
  const urlList = Array.from(new Set(records.map((record) => record.targetUrl))).slice(0, 10_000);
  return JSON.stringify(
    {
      host: brandDomain,
      key: cleanKey,
      keyLocation: `https://${brandDomain}/${cleanKey}.txt`,
      urlList,
    },
    null,
    2,
  );
}

export function scoreImageRankAndViral(input: {
  filename: string;
  format: string;
  bytesSize: number;
  width?: number | undefined;
  metadataTagsCount: number;
  altText: string;
  hasSchema: boolean;
  hasMultiAspectCreatives: boolean;
}): ImageRankAudit {
  const isFastFormat = /webp|avif/i.test(input.format);
  const isFastLcp = input.bytesSize > 0 && input.bytesSize <= 220 * 1024;
  const hasDiscoverWidth = input.width === undefined || input.width <= 0 || input.width >= 1200;
  const hasDescriptiveFilename =
    /^[a-z0-9]+(?:-[a-z0-9]+){2,}\.(?:webp|jpg|jpeg|png|avif)$/i.test(input.filename) &&
    !/^(img|dsc|pxl|photo|image)[_-]?\d+/i.test(input.filename);
  const cleanMetadata = input.metadataTagsCount <= 5;
  const strongAlt = input.altText.trim().length >= 25;

  const checks: RankAuditCheck[] = [
    {
      id: "format",
      label: "Next-Gen WebP/AVIF Format",
      passed: isFastFormat,
      points: isFastFormat ? 15 : 5,
      maxPoints: 15,
      tip: isFastFormat
        ? "WebP/AVIF delivers fast Google Core Web Vitals (LCP)."
        : "Convert JPEG/PNG to WebP for faster page loads and higher Google rank.",
    },
    {
      id: "lcp-weight",
      label: "Fast LCP File Size (<= 220 KB) & >=1200px Discover Width",
      passed: isFastLcp && hasDiscoverWidth,
      points: isFastLcp && hasDiscoverWidth ? 15 : isFastLcp || hasDiscoverWidth ? 8 : 3,
      maxPoints: 15,
      tip:
        isFastLcp && hasDiscoverWidth
          ? "Lightweight WebP >=1200px passes both Mobile LCP and Google Discover size gates."
          : "Target >=1200px wide WebP under 220 KB with max-image-preview:large.",
    },
    {
      id: "seo-filename",
      label: "Keyword-Rich Dynamic Filename",
      passed: hasDescriptiveFilename,
      points: hasDescriptiveFilename ? 15 : 4,
      maxPoints: 15,
      tip: hasDescriptiveFilename
        ? "Descriptive hyphenated slug helps Google Images understand subject."
        : "Avoid generic IMG_001 names; use <prefix>-<product-keywords>-01.webp.",
    },
    {
      id: "clean-footprint",
      label: "Zero Competitor & Edit History Footprint",
      passed: cleanMetadata,
      points: cleanMetadata ? 15 : 0,
      maxPoints: 15,
      tip: cleanMetadata
        ? "Source EXIF/XMP/history wiped cleanly (Brand Creator & Copyright preserved)."
        : `${input.metadataTagsCount} embedded tags detected; scrub A–Z before publishing.`,
    },
    {
      id: "alt-text",
      label: "Descriptive Product Alt Text (>= 25 chars)",
      passed: strongAlt,
      points: strongAlt ? 15 : 0,
      maxPoints: 15,
      tip: strongAlt
        ? "Alt text clearly describes product specs + brand."
        : "Include carat, cut, setting, metal & brand in Alt text.",
    },
    {
      id: "structured-data",
      label: "Merchant Product + Licensable ImageObject JSON-LD & XML Sitemap",
      passed: input.hasSchema,
      points: input.hasSchema ? 15 : 0,
      maxPoints: 15,
      tip: input.hasSchema
        ? "Includes MerchantReturnPolicy, ShippingDetails, ImageObject license & clean XML sitemap."
        : "Generate Product + ImageObject JSON-LD & image-sitemap.xml for instant indexing.",
    },
    {
      id: "viral-ratios",
      label: "6-Surface Viral Ratios (1:1, 16:9 Discover, OG, 4:5, 2:3 Pin, 9:16)",
      passed: input.hasMultiAspectCreatives,
      points: input.hasMultiAspectCreatives ? 10 : 0,
      maxPoints: 10,
      tip: input.hasMultiAspectCreatives
        ? "Covers Shopping 1500px, Discover 16:9, OG 1200x630, Feed 4:5, Pinterest 2:3 & Reels 9:16."
        : "Render all 6 surface sizes for Search, Discover, Shopping, Pinterest & Reels.",
    },
  ];

  const score = checks.reduce((sum, check) => sum + check.points, 0);
  const grade: ImageRankAudit["grade"] =
    score >= 85 ? "Instant-Rank Ready" : score >= 60 ? "Good Potential" : "Needs Optimization";

  return { score, grade, checks };
}
