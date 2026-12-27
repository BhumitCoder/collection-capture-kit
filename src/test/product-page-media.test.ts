import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createUniversalCollectionsArchive,
  extractCollectionsFromSiteData,
  extractProductDetailFromHtml,
  fetchUniversalProductDetail,
  getUniversalProductAssets,
  storeVisitRules,
  type UniversalProductSummary,
} from "@/lib/non-shopify-storefront";
import { fileNameHasCode, productFileCodes } from "@/lib/product-page-media";
import type { ExportProgress } from "@/lib/shopify-storefront";
import { SAMPLE_JPEG } from "@/test/fixtures/sample-stores";

const SITE = "https://www.jeweler.example";
const CDN = "https://cdn.jeweler.example/media";
const RING_URL = `${SITE}/4-1-2-ctw-curve-serpent-cocktail-ring-platinum/pid/CURRIGRVR10187-PL4`;
const RING_TITLE = "4 1/2 ctw Curve Serpent Cocktail Ring";

/** Everything a store wraps around a product: menu, pop-up, banners, sketches, other products. */
const pageAround = (
  product: string,
  extraScript = "",
) => `<!doctype html><html><body class="has-menu-open product-page">
  <div class="site-top">
    <div role="dialog" aria-label="Main menu"><ul>
      <li><a href="${SITE}/engagement-rings"><img src="${CDN}/menu/engagement.jpg"></a></li>
      <li><img src="${CDN}/menu/ring-with-sketch.jpg" alt="Design your own ring"></li>
    </ul></div>
    <div class="mega-menu"><img src="${CDN}/menu/emerald-eternity-band.jpg"><img src="${CDN}/menu/leaf-band.jpg"></div>
  </div>
  <main>
    <div class="promo-banner"><img src="${CDN}/banners/holiday-wide.jpg"></div>
    ${product}
    <section><h2>Why choose us</h2><img src="${CDN}/about/workbench.jpg"><img src="${CDN}/about/sketch-1.jpg"><video src="${CDN}/about/factory-film.mp4"></video></section>
    <section><h2>You may also like</h2>
      <div class="card"><a href="${SITE}/curve-wave-ring/pid/CURRIGRV10151-GWY4"><img src="${CDN}/CURRIGRV10151-GWY4_1.jpg"></a></div>
      <div class="card"><img src="${CDN}/CURRIGRV10150-GWY4_1.jpg" onclick="go()"></div>
    </section>
    <div class="customer-reviews"><img src="${CDN}/ugc/customer-hand.jpg"></div>
  </main>
  <footer><img src="${CDN}/footer/store-front.jpg"></footer>
  <div class="klaviyo-popup"><img src="${CDN}/popup/guest-list-hand.jpg"></div>
  <script>window.recent=[{"img":"https:\\/\\/cdn.jeweler.example\\/media\\/CUREAGRVE10153-PL4_1.jpg"}];${extraScript}</script>
</body></html>`;

const schema = `<script type="application/ld+json">{"@type":"Product","name":"${RING_TITLE}","sku":"CURRIGRVR10187-PL4",
  "image":["${CDN}/large/CURRIGRVR10187-PL4_1.jpg"],"offers":{"price":"5795","priceCurrency":"USD"}}</script>`;

const read = (html: string, productUrl = RING_URL) => {
  const detail = extractProductDetailFromHtml({ html, productUrl });
  return {
    detail,
    files: detail.images.map(({ url }) => url.replace(`${CDN}/`, "")),
    videos: [...detail.videos.map(({ url }) => url), ...(detail.videoLinks ?? [])],
  };
};

describe("photos of one product on a crowded store page", () => {
  it("keeps the gallery and leaves menus, banners, pop-ups and other products out", () => {
    const { files, videos, detail } = read(
      pageAround(`${schema}<div class="row">
        <div class="pdp-image-slider">
          <div class="slide"><img src="${CDN}/small/CURRIGRVR10187-PL4_1.jpg" alt="${RING_TITLE}"></div>
          <div class="slide" data-player="https://player.vimeo.com/video/900100200"><img data-lazy="${CDN}/large/CURRIGRVR10187-PL4_2.jpg"></div>
          <div class="slide"><img data-lazy="${CDN}/large/serpent-on-hand.jpg"></div>
        </div>
        <div class="info"><h1>${RING_TITLE}</h1><img src="${CDN}/icons/mail.png"></div></div>`),
    );
    expect(files).toEqual([
      "large/CURRIGRVR10187-PL4_1.jpg",
      "large/CURRIGRVR10187-PL4_2.jpg",
      "large/serpent-on-hand.jpg",
    ]);
    expect(videos).toEqual(["https://player.vimeo.com/video/900100200"]);
    expect(detail.leftOutImages).toEqual(
      expect.arrayContaining([`${CDN}/banners/holiday-wide.jpg`, `${CDN}/about/sketch-1.jpg`]),
    );
    expect(getUniversalProductAssets(detail).map((asset) => asset.path)).toEqual([
      "images/01-4-1-2-ctw-curve-serpent-cocktail-ring-platinum.jpg",
      "images/02-4-1-2-ctw-curve-serpent-cocktail-ring-platinum.jpg",
      "images/03-4-1-2-ctw-curve-serpent-cocktail-ring-platinum.jpg",
    ]);
  });

  it("finds the gallery from the title when the store gives its blocks no telling names", () => {
    const { files, videos } = read(
      pageAround(`<div class="a1"><div class="b2"><img src="${CDN}/p/1.jpg"><img src="${CDN}/p/2.jpg"></div>
        <div class="c3"><h1>${RING_TITLE}</h1></div></div>`),
    );
    expect(files).toEqual(["p/1.jpg", "p/2.jpg"]);
    expect(videos).toEqual([]);
  });

  it("reads a gallery that only a script holds, in the colour of this page", () => {
    const script = `var g={"a":"https:\\/\\/cdn.jeweler.example\\/media\\/CURRIGRVR10187-PL4_1.jpg",
      "b":"//cdn.jeweler.example/media/CURRIGRVR10187-PL4_2.jpg","c":"//cdn.jeweler.example/media/CURRIGRVR10187-GY4_1.jpg",
      "v":"https:\\/\\/player.vimeo.com\\/video\\/900100300"}`;
    const { files, videos } = read(
      pageAround(
        `<div class="row"><div id="gallery-root"></div><h1>${RING_TITLE}</h1></div>`,
        script,
      ),
    );
    expect(files).toEqual(["CURRIGRVR10187-PL4_1.jpg", "CURRIGRVR10187-PL4_2.jpg"]);
    expect(videos).toEqual(["https://player.vimeo.com/video/900100300"]);
  });

  it("drops another product's file that slipped into the gallery", () => {
    const { files } = read(
      pageAround(`<div class="product-gallery"><img src="${CDN}/CURRIGRVR10187-PL4_1.jpg">
        <img src="${CDN}/CURRIGRV10151-GWY4_1.jpg"><img src="${CDN}/IMG_10151.jpg"></div><h1>${RING_TITLE}</h1>`),
    );
    expect(files).toEqual(["CURRIGRVR10187-PL4_1.jpg", "IMG_10151.jpg"]);
  });

  it("saves nothing rather than banners when no photo can be matched", () => {
    const { files } = read(pageAround(`<div class="row"><h1>${RING_TITLE}</h1></div>`));
    expect(files.filter((file) => /menu|banner|popup|footer|ugc|CURRIGRV1015/.test(file))).toEqual(
      [],
    );
  });

  it("matches file names by article code, not by a shared beginning", () => {
    const codes = productFileCodes({ pathSegments: ["", "pid", "CURRIGRVR10187-PL4"], ids: [] });
    expect(codes).toEqual(["currigrvr10187pl4", "currigrvr10187"]);
    expect(fileNameHasCode(`${CDN}/currigrvr10187_pl4-3.jpg`, codes)).toBe(true);
    expect(fileNameHasCode(`${CDN}/CURRIGRVR10186-PL4_1.jpg`, codes)).toBe(false);
  });
});

describe("a store that refuses a page now and then", () => {
  const normalPause = storeVisitRules.pauseAfterRefusalMs;
  afterEach(() => {
    storeVisitRules.pauseAfterRefusalMs = normalPause;
    vi.restoreAllMocks();
  });

  const ring = (n: number, host: string): UniversalProductSummary => ({
    id: `${host}-${n}`,
    title: `Ring ${n}`,
    handle: `ring-${n}`,
    url: `https://${host}/ring-${n}`,
    collectionHandle: "rings",
    images: [],
  });
  const answerLikeApp = (refusals: (visit: number) => boolean, canRetry = true) => {
    const visits: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/media")) {
        return new Response(SAMPLE_JPEG as BodyInit, { headers: { "content-type": "image/jpeg" } });
      }
      const product = new URL(url, "https://vault.example").searchParams.get("url") ?? "";
      visits.push(product);
      if (refusals(visits.length)) {
        return Response.json({ error: "Refused (403).", refused: true, canRetry }, { status: 403 });
      }
      return Response.json({
        id: product,
        title: product,
        handle: product.split("/").pop(),
        url: product,
        images: [{ url: `${product}/a.jpg` }, { url: `${product}/b.jpg` }],
        videos: [],
      });
    });
    return visits;
  };

  it("waits, asks once more, and then gives a clear error", async () => {
    storeVisitRules.pauseAfterRefusalMs = 30;
    const visits = answerLikeApp((visit) => visit === 1);
    const waits: string[] = [];
    const url = "https://busy.example/ring-1";
    const detail = await fetchUniversalProductDetail(url, undefined, (_, why) => waits.push(why));
    expect(detail.images).toHaveLength(2);
    expect(waits).toEqual(["refused"]);
    expect(visits).toHaveLength(2);

    // The page was just read, so a download right after the preview doesn't visit the store again.
    await fetchUniversalProductDetail(url);
    expect(visits).toHaveLength(2);

    vi.restoreAllMocks();
    const refused = answerLikeApp(() => true);
    await expect(fetchUniversalProductDetail("https://busy.example/ring-2")).rejects.toThrow("403");
    expect(refused).toHaveLength(2);

    vi.restoreAllMocks();
    const botCheck = answerLikeApp(() => true, false);
    await expect(fetchUniversalProductDetail("https://busy.example/ring-3")).rejects.toThrow("403");
    expect(botCheck).toHaveLength(1);
  });

  it("shows a percentage that only goes up and ends at 100, also over several categories", async () => {
    answerLikeApp(() => false);
    const collection = (handle: string) => ({
      id: handle,
      title: handle,
      handle,
      url: `https://calm.example/${handle}`,
      products_count: 3,
      image: null,
      source: "page" as const,
    });
    const run = async (handles: string[]) => {
      const seen: ExportProgress[] = [];
      await createUniversalCollectionsArchive(
        "https://calm.example",
        handles.map((handle) => ({
          collection: collection(handle),
          products: [1, 2, 3].map((n) => ring(n, `${handle}.example`)),
        })),
        (progress) => seen.push(progress),
      );
      return seen.map(({ percent }) => percent ?? -1);
    };
    const one = await run(["rings"]);
    expect(one).toEqual([...one].sort((a, b) => a - b));
    expect(one[0]).toBe(0);
    expect(one.at(-1)).toBe(100);
    const several = await run(["studs", "hoops"]);
    expect(several).toEqual([...several].sort((a, b) => a - b));
    expect(several.at(-1)).toBeGreaterThanOrEqual(99);
  });
});

describe("categories read from a sitemap", () => {
  it("leaves out numbered list pages and guides", () => {
    const { collections } = extractCollectionsFromSiteData({
      origin: SITE,
      targetUrl: `${SITE}/`,
      html: "",
      sitemapUrls: [],
      sitemapProductUrls: [RING_URL],
      sitemapCategoryUrls: [
        `${SITE}/curve-collection`,
        `${SITE}/new-in/3`,
        `${SITE}/education-guide/find-the-right-metal`,
        `${SITE}/store-locator`,
      ],
      wpCategories: [],
    });
    expect(collections.map(({ title }) => title)).toEqual(["All Products", "Curve Collection"]);
  });
});
