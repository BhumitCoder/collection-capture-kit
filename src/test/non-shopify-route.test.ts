import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createUniversalCollectionsArchive,
  discoverUniversalSite,
  fetchUniversalCollectionProducts,
  storeVisitRules,
  type UniversalCollection,
  type UniversalProductSummary,
} from "@/lib/non-shopify-storefront";
import { Route as MediaRoute } from "@/routes/api/media";
import { Route as NonShopifyRoute } from "@/routes/api/non-shopify";
import { answerFromSampleStores } from "@/test/fixtures/sample-stores";

type Handler = (ctx: { request: Request }) => Promise<Response>;

function getHandler(route: unknown): Handler {
  const options = (route as { options: { server?: { handlers?: { GET?: Handler } } } }).options;
  const handler = options.server?.handlers?.GET;
  if (!handler) throw new Error("Route has no GET handler.");
  return handler;
}

/** Sends app calls to the real route handlers, and the handlers' own calls to the sample stores. */
function connectAppToSampleStores(): string[] {
  const storeRequests: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/")) {
      const handler = getHandler(url.startsWith("/api/media") ? MediaRoute : NonShopifyRoute);
      return handler({ request: new Request(`https://vault.example${url}`) });
    }
    // A browser may not read another site's files directly; only the app's server can.
    if (init?.redirect !== "manual") throw new TypeError("Failed to fetch");
    storeRequests.push(url);
    return answerFromSampleStores(url);
  });
  return storeRequests;
}

async function collectAll(
  origin: string,
  collection: UniversalCollection,
): Promise<UniversalProductSummary[]> {
  const found = new Map<string, UniversalProductSummary>();
  for (let page = 1; page <= 10; page += 1) {
    const batch = await fetchUniversalCollectionProducts(origin, collection, page);
    for (const product of batch.products) found.set(product.id, product);
    if (!batch.hasMore) break;
  }
  return Array.from(found.values());
}

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

async function downloadCategory(address: string, categoryTitle: RegExp) {
  const site = await discoverUniversalSite(address);
  const collection = site.collections.find((c) => categoryTitle.test(c.title));
  expect(
    collection,
    `category ${categoryTitle} in ${site.collections.map((c) => c.title).join(", ")}`,
  ).toBeDefined();
  const products = await collectAll(site.origin, collection!);
  const { blob, result } = await createUniversalCollectionsArchive(
    site.origin,
    [{ collection: collection!, products }],
    () => {},
  );
  const zip = await JSZip.loadAsync(await readBlob(blob));
  const zipNames = Object.keys(zip.files)
    .filter((name) => !zip.files[name]?.dir)
    .sort();
  const media = zipNames.filter((name) => /\/(?:images|videos)\/[^/]+$/.test(name));
  return { site, products, result, media, zip, zipNames };
}

describe("non-Shopify download, from address to ZIP", () => {
  let storeRequests: string[] = [];
  beforeEach(() => {
    storeRequests = connectAppToSampleStores();
    storeVisitRules.pauseAfterRefusalMs = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("WooCommerce without the store API, typed without www", async () => {
    const { site, products, media, result } = await downloadCategory("woo.example", /^Rings$/);
    expect(site.origin).toBe("https://www.woo.example");
    expect(site.collections.map((c) => c.title)).toEqual(
      expect.arrayContaining(["Rings", "Earrings"]),
    );
    expect(products.map((p) => p.handle).sort()).toEqual(["cushion", "oval", "pear"]);
    expect(result.skipped).toBe(0);
    expect(media).toHaveLength(6);
  });

  it("WooCommerce 'all products' lists the whole sitemap, not only the home page", async () => {
    const { products } = await downloadCategory("https://www.woo.example/", /^All Products$/);
    expect(products.map((p) => p.handle).sort()).toEqual(["cushion", "oval", "pear", "studs"]);
  });

  it("WooCommerce store API photos are used when a product page refuses the visit", async () => {
    const { products, media, result } = await downloadCategory("https://wooapi.example", /Rings/);
    expect(products[0]?.title).toBe("Halo & Pave");
    expect(media).toHaveLength(2);
    expect(result.files).toBe(2);
  });

  it("Magento: one-level .html addresses, ?p= pages and script gallery", async () => {
    const { site, products, media } = await downloadCategory("www.magento.example", /^Rings$/);
    expect(site.collections.map((c) => c.title)).toContain("Bracelets");
    expect(products.map((p) => p.title).sort()).toEqual(["oval-band", "pear-band", "round-band"]);
    expect(media).toHaveLength(6);
  });

  it("custom React shop: minified links, shared image address, storage-bucket file type", async () => {
    const { products, media } = await downloadCategory("next.example", /^Rings$/);
    expect(products).toHaveLength(2);
    expect(media).toHaveLength(6);
    expect(storeRequests).toContain("https://next.example/photos/solace-b.jpg");
  });

  it("old PHP shop: ?id= products, <base> tag, http:// photos", async () => {
    const { products, media } = await downloadCategory("http://php.example", /Bangles/);
    expect(products).toHaveLength(2);
    expect(media).toHaveLength(2);
  });

  it("site builder shop: commas in photo addresses, late-loading and text-only cards", async () => {
    const { products, media } = await downloadCategory("builder.example", /Shop|All Products/);
    expect(products.map((p) => p.handle).sort()).toEqual(["luna", "sol"]);
    expect(media).toHaveLength(2);
    expect(storeRequests.filter((u) => u.includes("static.builder.example"))).toEqual(
      expect.arrayContaining([
        "https://static.builder.example/media/luna.jpg/v1/fill/w_1200,h_1200,al_c,q_90/luna.jpg",
      ]),
    );
  });

  it("store laid out like grownbrilliance.com: one folder per product, as Shopify exports", async () => {
    const { site, products, result, zipNames, zip } = await downloadCategory(
      "jeweler.example",
      /^Bracelets$/,
    );
    expect(site.origin).toBe("https://www.jeweler.example");
    expect(site.crawlDelaySeconds).toBe(0.05);
    expect(site.engine).toBe("sitemap+html");
    expect(site.initialCollectionHandle).toBe("bracelets");
    const titles = site.collections.map((c) => c.title);
    expect(titles).toEqual(expect.arrayContaining(["Bracelets", "Rings", "Best Sellers Rings"]));
    expect(site.collections.find((c) => c.handle === "all-products")?.products_count).toBe(3);
    expect(products.map((p) => p.handle)).toEqual([
      "wave-tennis-bracelet-white-gold",
      "classic-tennis-bracelet-yellow-gold",
    ]);

    // "View More" has no link to follow, so the app must be able to say the list is not complete.
    const bracelets = site.collections.find((c) => c.handle === "bracelets")!;
    const firstPage = await fetchUniversalCollectionProducts(site.origin, bracelets, 1);
    expect(firstPage).toMatchObject({ hasMore: false, hasHiddenProducts: true });

    const folder = (slug: string) => [
      `bracelets/products/${slug}/images/01-${slug}.jpg`,
      `bracelets/products/${slug}/images/02-${slug}.jpg`,
      `bracelets/products/${slug}/images/03-${slug}.jpg`,
      `bracelets/products/${slug}/product.json`,
      `bracelets/products/${slug}/videos/01-${slug}.mp4`,
      `bracelets/products/${slug}/videos/video-links.txt`,
    ];
    expect(zipNames).toEqual(
      [
        "bracelets/collection-cover.jpg",
        "bracelets/manifest.json",
        ...folder("classic-tennis-bracelet-yellow-gold"),
        ...folder("wave-tennis-bracelet-white-gold"),
      ].sort(),
    );
    const links = await zip
      .file("bracelets/products/wave-tennis-bracelet-white-gold/videos/video-links.txt")
      ?.async("string");
    expect(links).toContain("https://player.vimeo.com/video/637443181?h=43926a9bac");
    expect(result.files).toBe(9);
    expect(result.failures?.join(" ")).toContain("plays only on another website");

    // The store asks robots to leave ?-addresses alone, and hides a link to catch careless ones.
    // (The one fixed question every store gets, whether it runs WooCommerce, is not such a page.)
    const visits = storeRequests.filter(
      (u) => u.startsWith("https://www.jeweler.example") && !u.includes("/wp-json/"),
    );
    expect(visits.filter((u) => u.includes("?") || u.includes("bait"))).toEqual([]);
  });

  it("pasting one product link downloads just that product", async () => {
    const site = await discoverUniversalSite(
      "https://jeweler.example/oval-solitaire-ring-platinum/pid/RG1-PL2?category_id=2",
    );
    expect(site.directProducts).toHaveLength(1);
    expect(site.directProducts?.[0]?.handle).toBe("oval-solitaire-ring-platinum");
  });

  it("says so plainly when a store turns the app away, and does not try again", async () => {
    await expect(discoverUniversalSite("guarded.example")).rejects.toThrow(
      /protection against automatic visitors/,
    );
    expect(storeRequests.filter((u) => u === "https://guarded.example/")).toHaveLength(1);
    await expect(discoverUniversalSite("quiet.example")).rejects.toThrow(
      /protection against automatic visitors/,
    );
  });

  it("explains a page that only a browser can fill in", async () => {
    const site = await discoverUniversalSite("script.example");
    await expect(
      fetchUniversalCollectionProducts(site.origin, site.collections[0]!, 1),
    ).rejects.toThrow(/inside a visitor's browser/);
  });

  it("stops asking for product pages once a store has refused three in a row", async () => {
    const products = Array.from({ length: 20 }, (_, index) => ({
      id: `p${index}`,
      title: `Ring ${index}`,
      handle: `ring-${index}`,
      url: `https://guarded.example/product/ring-${index}`,
      collectionHandle: "rings",
      images: [],
    }));
    const { result } = await createUniversalCollectionsArchive(
      "https://guarded.example",
      [
        {
          collection: {
            id: "rings",
            title: "Rings",
            handle: "rings",
            url: "https://guarded.example/rings",
            products_count: 20,
            image: null,
            source: "page",
          },
          products,
        },
      ],
      () => {},
    );
    expect(result.files).toBe(0);
    expect(result.skipped).toBe(20);
    // Four pages are open at once, and each may be asked for a second time.
    expect(storeRequests.length).toBeLessThanOrEqual(8);
  });
});
