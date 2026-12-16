import { describe, expect, it } from "vitest";

import {
  buildGoogleMerchantFeedTsv,
  buildImageAltText,
  buildImageSitemapXml,
  buildIndexNowPayload,
  buildProductSeoRecord,
  buildSeoKitCsv,
  buildSeoMetaDescription,
  buildSeoMetaTitle,
  buildShopifyHeadSnippet,
  DEFAULT_BRAND_SEO,
  normalizeBrandDomain,
  scoreImageRankAndViral,
  slugifySeo,
  stripSourceBrandText,
} from "@/lib/seo-kit";

describe("Times Jewels SEO kit generator", () => {
  it("strips source vendor and store domain tokens from titles cleanly", () => {
    expect(
      stripSourceBrandText(
        "Stienhardt 1.5ct Oval Diamond Hidden Halo Ring - stienhardt.com",
        "Stienhardt",
        "https://stienhardt.com",
      ),
    ).toBe("1.5ct Oval Diamond Hidden Halo Ring");
  });

  it("normalizes brand domains and generates concise SEO slugs", () => {
    expect(normalizeBrandDomain("https://www.TimesJewels.com/collections/rings")).toBe(
      "timesjewels.com",
    );
    expect(slugifySeo("18k Émerald Cut Diamond Solitaire Ring!")).toBe(
      "18k-emerald-cut-diamond-solitaire-ring",
    );
  });

  it("keeps Meta Title <= 60 chars and Meta Description <= 155 chars", () => {
    const title = buildSeoMetaTitle(
      "2.0ct Radiant Cut Lab-Grown Diamond Hidden Halo Engagement Ring in 18k Yellow Gold",
      DEFAULT_BRAND_SEO.brandName,
    );
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title).toContain("| Times Jewels");

    const desc = buildSeoMetaDescription(
      "2.0ct Radiant Cut Lab-Grown Diamond Hidden Halo Engagement Ring in 18k Yellow Gold",
      "Engagement Ring",
      DEFAULT_BRAND_SEO.brandName,
    );
    expect(desc.length).toBeLessThanOrEqual(155);
    expect(desc).toContain("Times Jewels");
  });

  it("builds unique per-angle alt texts, Product JSON-LD, and Excel-safe CSV", () => {
    expect(buildImageAltText("Oval Solitaire Ring", "Times Jewels", 0)).toContain(
      "primary studio view",
    );
    expect(buildImageAltText("Oval Solitaire Ring", "Times Jewels", 1)).toContain(
      "side profile & setting detail",
    );

    const record = buildProductSeoRecord({
      rawTitle: "Stienhardt 1.5ct Oval Solitaire Ring",
      rawProductType: "Engagement Ring",
      sourceVendor: "Stienhardt",
      storeOrigin: "https://stienhardt.com",
      priceCents: 325000,
      folder: "1-5ct-oval-solitaire-ring",
      seoHandle: "1-5ct-oval-solitaire-ring",
      imagePaths: [
        "images/times-jewels-1-5ct-oval-solitaire-ring-01.webp",
        "images/times-jewels-1-5ct-oval-solitaire-ring-02.webp",
      ],
      brand: DEFAULT_BRAND_SEO,
    });

    expect(record.title).toBe("1.5ct Oval Solitaire Ring");
    expect(record.targetUrl).toBe("https://timesjewels.com/products/1-5ct-oval-solitaire-ring");
    expect(record.jsonLd["@type"]).toBe("Product");
    expect(record.jsonLd["brand"]).toEqual({ "@type": "Brand", name: "Times Jewels" });
    expect(JSON.stringify(record.jsonLd).toLowerCase()).not.toContain("stienhardt");

    const csv = buildSeoKitCsv([record]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("timesjewels.com/products/1-5ct-oval-solitaire-ring");
    expect(csv).toContain("times-jewels-1-5ct-oval-solitaire-ring-01.webp");
    expect(csv.toLowerCase()).not.toContain("stienhardt");

    const xml = buildImageSitemapXml([record], DEFAULT_BRAND_SEO);
    expect(xml).toContain("<image:image>");
    expect(xml).toContain(
      "https://timesjewels.com/images/times-jewels-1-5ct-oval-solitaire-ring-01.webp",
    );
    expect(xml).not.toContain("<image:caption>");
    expect(xml).not.toContain("<image:title>");

    const tsv = buildGoogleMerchantFeedTsv([record], DEFAULT_BRAND_SEO);
    expect(tsv).toContain("3250.00 USD");
    expect(tsv).toContain("Times Jewels");
    expect(tsv).toContain("lifestyle_image_link");

    const headHtml = buildShopifyHeadSnippet(record, DEFAULT_BRAND_SEO);
    expect(headHtml).toContain('content="max-image-preview:large"');
    expect(headHtml).toContain('fetchpriority="high"');
    expect(headHtml).toContain('property="og:image"');

    const indexNow = JSON.parse(buildIndexNowPayload([record], DEFAULT_BRAND_SEO)) as {
      host: string;
      urlList: string[];
    };
    expect(indexNow.host).toBe("timesjewels.com");
    expect(indexNow.urlList).toEqual([
      "https://timesjewels.com/products/1-5ct-oval-solitaire-ring",
    ]);

    const audit = scoreImageRankAndViral({
      filename: "times-jewels-1-5ct-oval-solitaire-ring-01.webp",
      format: "WebP",
      bytesSize: 120_000,
      width: 1500,
      metadataTagsCount: 0,
      altText: record.images[0]?.alt ?? "",
      hasSchema: true,
      hasMultiAspectCreatives: true,
    });
    expect(audit.score).toBe(100);
    expect(audit.grade).toBe("Instant-Rank Ready");
  });
});
