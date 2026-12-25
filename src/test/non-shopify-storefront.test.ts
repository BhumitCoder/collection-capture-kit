import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createUniversalCollectionsArchive,
  extractCollectionProductsFromHtml,
  extractCollectionsFromSiteData,
  extractProductDetailFromHtml,
  parseSitemapXmlUrls,
} from "@/lib/non-shopify-storefront";
import { FULL_CLEAN_OPTIONS } from "@/lib/shopify-storefront";

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe("universal non-Shopify catalog scraper & exporter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses XML sitemaps and extracts grouped collections dynamically from non-Shopify sites", () => {
    const indexXml = `
      <sitemapindex>
        <sitemap><loc>https://vibhini.com/sitemap-products.xml</loc></sitemap>
      </sitemapindex>
    `;
    const parsedIndex = parseSitemapXmlUrls(indexXml);
    expect(parsedIndex.sitemapIndexUrls).toEqual(["https://vibhini.com/sitemap-products.xml"]);

    const sitemapUrls = [
      "https://vibhini.com/rings/quill-emerald-cut-solitaire-vr260001/",
      "https://vibhini.com/rings/ondine-radiant-cut-solitaire-vr260015/",
      "https://vibhini.com/earrings/asscher-star-studs-ve263030/",
      "https://vibhini.com/about/",
    ];

    const discovery = extractCollectionsFromSiteData({
      origin: "https://vibhini.com",
      targetUrl: "https://vibhini.com/",
      html: `<title>VIBHINI</title><nav><a href="/rings/">Rings</a><a href="/earrings/">Earrings</a></nav>`,
      sitemapUrls,
    });

    expect(discovery.engine).toBe("sitemap+html");
    expect(discovery.collections.map((c) => c.handle)).toContain("rings");
    expect(discovery.collections.map((c) => c.handle)).toContain("earrings");
    const rings = discovery.collections.find((c) => c.handle === "rings");
    expect(rings?.products_count).toBe(2);
    expect(discovery.collections.some((c) => c.handle === "about")).toBe(false);
  });

  it("supports WooCommerce categories and category-specific URL entry", () => {
    const wcDiscovery = extractCollectionsFromSiteData({
      origin: "https://example-woo.com",
      targetUrl: "https://example-woo.com/product-category/bracelets/",
      html: `<title>Example Woo Store</title>`,
      sitemapUrls: [],
      wpCategories: [
        { id: 10, name: "Rings", slug: "rings", count: 14 },
        { id: 20, name: "Bracelets", slug: "bracelets", count: 8 },
        { id: 30, name: "Empty", slug: "empty", count: 0 },
      ],
    });

    expect(wcDiscovery.engine).toBe("woocommerce");
    expect(wcDiscovery.collections).toHaveLength(2);
    expect(wcDiscovery.initialCollectionHandle).toBe("wc:20");
  });

  it("extracts category products with pagination and highest-res product images + videos", () => {
    const categoryHtml = `
      <html>
        <head>
          <script type="application/ld+json">
            {"@type":"ItemList","itemListElement":[{"@type":"ListItem","name":"Quill Solitaire","url":"https://vibhini.com/rings/quill-solitaire-vr1/"}]}
          </script>
        </head>
        <body>
          <a href="/rings/quill-solitaire-vr1/">
            <img src="/media/quill-960.jpg" srcset="/media/quill-480.jpg 480w, /media/quill-1600.jpg 1600w" alt="Quill Solitaire" />
          </a>
          <a href="/rings/page/2/">Next</a>
        </body>
      </html>
    `;

    const list = extractCollectionProductsFromHtml({
      html: categoryHtml,
      pageUrl: "https://vibhini.com/rings/",
      collectionHandle: "rings",
      page: 1,
    });

    expect(list.products).toHaveLength(1);
    expect(list.products[0]?.title).toBe("Quill Solitaire");
    expect(list.products[0]?.images[0]?.src).toBe("https://vibhini.com/media/quill-1600.jpg");
    expect(list.hasMore).toBe(true);

    const productHtml = `
      <html>
        <head>
          <script type="application/ld+json">
            {"@type":"ProductGroup","name":"Quill Emerald-Cut Solitaire","brand":{"@type":"Brand","name":"VIBHINI"},"offers":{"price":"1450","priceCurrency":"USD"}}
          </script>
        </head>
        <body>
          <img src="/media/quill-front-480.jpg" srcset="/media/quill-front-480.jpg 480w, /media/quill-front-1600.jpg 1600w" />
          <img src="/media/quill-side-960.jpg" srcset="/media/quill-side-1600.jpg 1600w" />
          <img src="/assets/logo.png" />
          <video poster="/media/quill-poster.jpg">
            <source src="/media/quill-video.mp4" type="video/mp4" />
          </video>
        </body>
      </html>
    `;

    const detail = extractProductDetailFromHtml({
      html: productHtml,
      productUrl: "https://vibhini.com/rings/quill-solitaire-vr1/",
    });

    expect(detail.title).toBe("Quill Emerald-Cut Solitaire");
    expect(detail.vendor).toBe("VIBHINI");
    expect(detail.price).toBe(145000);
    // Deduplicates -480/-960 down to highest-resolution -1600 only and skips logo.png!
    expect(detail.images.map((i) => i.url)).toEqual([
      "https://vibhini.com/media/quill-front-1600.jpg",
      "https://vibhini.com/media/quill-side-1600.jpg",
    ]);
    expect(detail.videos.map((v) => v.url)).toEqual(["https://vibhini.com/media/quill-video.mp4"]);
  });

  it("exports non-Shopify collection products (images + videos) into custom named folder cleanly", async () => {
    const cleanJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0xff, 0xd9]);
    const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/non-shopify?type=product")) {
        return new Response(
          JSON.stringify({
            id: "https://vibhini.com/rings/quill/",
            title: "Quill Ring",
            handle: "quill",
            url: "https://vibhini.com/rings/quill/",
            images: [{ url: "https://vibhini.com/media/quill-1600.jpg" }],
            videos: [{ url: "https://vibhini.com/media/quill.mp4", label: "Video 1" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith(".mp4")) {
        return new Response(mp4Bytes, { status: 200, headers: { "Content-Type": "video/mp4" } });
      }
      return new Response(cleanJpeg, { status: 200, headers: { "Content-Type": "image/jpeg" } });
    });

    const { blob, result } = await createUniversalCollectionsArchive(
      "https://vibhini.com",
      [
        {
          collection: {
            id: "rings",
            title: "Rings",
            handle: "rings",
            url: "https://vibhini.com/rings/",
            products_count: 1,
            image: null,
            source: "sitemap",
          },
          products: [
            {
              id: "https://vibhini.com/rings/quill/",
              title: "Quill Ring",
              handle: "quill",
              url: "https://vibhini.com/rings/quill/",
              collectionHandle: "rings",
              images: [{ src: "https://vibhini.com/media/quill-1600.jpg" }],
            },
          ],
        },
      ],
      () => {},
      undefined,
      { ...FULL_CLEAN_OPTIONS, customFolderName: "Vibhini Rings Clean" },
    );

    expect(result.files).toBe(2);
    const archive = await JSZip.loadAsync(await readBlobAsArrayBuffer(blob));
    const names = Object.keys(archive.files).filter((n) => !archive.files[n]?.dir);
    expect(names).toContain("Vibhini Rings Clean/item-01/images/image-01.jpg");
    expect(names).toContain("Vibhini Rings Clean/item-01/videos/video-01.mp4");
  });
});
