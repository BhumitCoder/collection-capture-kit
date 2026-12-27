/**
 * Small made-up stores that copy the page patterns of common non-Shopify platforms.
 * Nothing here is taken from a real store; every host uses the reserved `.example` ending.
 */

export type SamplePage = {
  status?: number;
  type?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
};

export type SampleStore = (url: URL) => SamplePage | undefined;

export const SAMPLE_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0xff, 0xd9,
]);

const html = (body: string): SamplePage => ({ type: "text/html; charset=utf-8", body });
const xml = (body: string): SamplePage => ({ type: "application/xml", body });
const image = (type = "image/jpeg", headers: Record<string, string> = {}): SamplePage => ({
  type,
  headers,
  body: SAMPLE_JPEG,
});
const redirect = (location: string): SamplePage => ({ status: 301, headers: { location } });
const urlset = (entries: string[]) =>
  xml(`<?xml version="1.0"?><urlset>${entries.map((e) => `<url>${e}</url>`).join("")}</urlset>`);
const loc = (url: string, extra = "") => `<loc>${url}</loc>${extra}`;

/** WordPress shop on www with the store API switched off: bare domain redirects to www. */
const wooWithoutApi: SampleStore = (url) => {
  const site = "https://www.woo.example";
  if (url.hostname === "woo.example") return redirect(`${site}${url.pathname}${url.search}`);
  if (url.hostname !== "www.woo.example") return undefined;
  const nav = `<nav><a href="${site}/">Home</a><a href="${site}/product-category/rings/">Rings</a>
    <a href="${site}/product-category/earrings/">Earrings</a><a href="${site}/about-us/">About</a></nav>`;
  const card = (slug: string) => `<li class="product"><a href="${site}/product/${slug}/">
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="${site}/wp-content/uploads/${slug}-300x300.jpg" alt="">
    <h2>${slug} ring</h2></a></li>`;
  switch (url.pathname) {
    case "/":
      return html(`<title>Woo Shop</title>${nav}${card("oval")}`);
    case "/product-category/rings/":
      return html(`<title>Rings</title>${nav}<ul>${card("oval")}${card("pear")}</ul>
        <a class="next page-numbers" href="${site}/product-category/rings/page/2/">Next</a>`);
    case "/product-category/rings/page/2/":
      return html(`<title>Rings</title>${nav}<ul>${card("cushion")}</ul>`);
    case "/product-category/earrings/":
      return html(`<title>Earrings</title>${nav}<ul>${card("studs")}</ul>`);
    case "/sitemap.xml":
      return redirect(`${site}/sitemap_index.xml`);
    case "/sitemap_index.xml":
      return xml(`<sitemapindex>
        <sitemap><loc>${site}/page-sitemap.xml</loc></sitemap>
        <sitemap><loc>${site}/product-sitemap.xml</loc></sitemap>
        <sitemap><loc>${site}/product_cat-sitemap.xml</loc></sitemap></sitemapindex>`);
    case "/page-sitemap.xml":
      return urlset([loc(`${site}/`), loc(`${site}/about-us/`)]);
    case "/product-sitemap.xml":
      return urlset(["oval", "pear", "cushion", "studs"].map((s) => loc(`${site}/product/${s}/`)));
    case "/product_cat-sitemap.xml":
      return urlset(["rings", "earrings"].map((s) => loc(`${site}/product-category/${s}/`)));
  }
  const product = url.pathname.match(/^\/product\/([a-z]+)\/$/)?.[1];
  if (product) {
    return html(`<title>${product}</title>
      <script type="application/ld+json">{"@context":"https://schema.org/","@graph":[{"@type":"Product",
        "name":"${product} ring","image":"${site}/wp-content/uploads/${product}.jpg",
        "offers":[{"@type":"Offer","price":"990.00","priceCurrency":"USD"}]}]}</script>
      ${nav}<h1>${product} ring</h1>
      <img src="${site}/wp-content/uploads/${product}-side-600x600.jpg"
        data-large_image="${site}/wp-content/uploads/${product}-side.jpg">`);
  }
  if (url.pathname.startsWith("/wp-content/uploads/")) return image();
  return undefined;
};

/** WordPress shop with the store API open but product pages that refuse automatic visits. */
const wooWithApi: SampleStore = (url) => {
  if (url.hostname !== "wooapi.example") return undefined;
  if (url.pathname === "/wp-json/wc/store/v1/products/categories") {
    return {
      type: "application/json",
      body: JSON.stringify([{ id: 7, name: "Rings", slug: "rings", count: 1 }]),
    };
  }
  if (url.pathname === "/wp-json/wc/store/v1/products") {
    return {
      type: "application/json",
      body: JSON.stringify([
        {
          id: 70,
          name: "Halo &amp; Pave",
          slug: "halo",
          permalink: "http://wooapi.example/product/halo/",
          prices: { price: "120000", currency_minor_unit: 2 },
          images: [
            { src: "http://wooapi.example/up/halo-1.jpg", alt: "" },
            { src: "https://wooapi.example/up/halo-2.jpg", alt: "" },
          ],
        },
      ]),
    };
  }
  if (url.pathname === "/") return html("<title>Woo API</title>");
  if (url.pathname.startsWith("/product/")) return { status: 403, type: "text/html", body: "No" };
  if (url.pathname.startsWith("/up/")) return image();
  return undefined;
};

/** Magento 2 shop: every address is one level deep and ends in .html, pages use ?p=2. */
const magento: SampleStore = (url) => {
  if (url.hostname !== "www.magento.example") return undefined;
  const site = "https://www.magento.example";
  const nav = `<nav><ul><li><a href="${site}/rings.html"><span>Rings</span></a></li>
    <li><a href="${site}/bracelets.html"><span>Bracelets</span></a></li></ul></nav>`;
  const card = (
    slug: string,
  ) => `<li class="item product"><a href="${site}/${slug}.html" class="photo">
    <img src="${site}/media/catalog/product/cache/abc123/${slug}.jpg" alt="${slug}"/></a>
    <strong><a href="${site}/${slug}.html">${slug}</a></strong></li>`;
  const products = ["oval-band", "pear-band", "round-band", "tennis-one"];
  if (url.pathname === "/") return html(`<title>Magento</title>${nav}`);
  if (url.pathname === "/rings.html") {
    return url.searchParams.get("p") === "2"
      ? html(`<title>Rings</title>${nav}<ol>${card("round-band")}</ol>`)
      : html(`<title>Rings</title>${nav}<ol>${card("oval-band")}${card("pear-band")}</ol>
          <a class="action next" href="${site}/rings.html?p=2">Next</a>`);
  }
  if (url.pathname === "/bracelets.html") {
    return html(`<title>Bracelets</title>${nav}<ol>${card("tennis-one")}</ol>`);
  }
  if (url.pathname === "/sitemap.xml") {
    return urlset([
      loc(`${site}/rings.html`),
      loc(`${site}/bracelets.html`),
      ...products.map((slug) =>
        loc(
          `${site}/${slug}.html`,
          `<image:image><image:loc>${site}/media/${slug}.jpg</image:loc></image:image>`,
        ),
      ),
    ]);
  }
  const slug = url.pathname.match(/^\/([a-z-]+)\.html$/)?.[1];
  if (slug && products.includes(slug)) {
    const gallery = [`${slug}.jpg`, `${slug}_side.jpg`].map((file) => ({
      thumb: `${site}/media/catalog/product/cache/t/${file}`,
      img: `${site}/media/catalog/product/cache/m/${file}`,
      full: `${site}/media/catalog/product/cache/f/${file}`,
      type: "image",
    }));
    return html(`<title>${slug}</title><meta property="og:type" content="product"/>${nav}<h1>${slug}</h1>
      <script type="text/x-magento-init">{"[data-gallery-role=gallery-placeholder]":
        {"mage/gallery/gallery":{"data":${JSON.stringify(gallery).replaceAll("/", "\\/")}}}}</script>`);
  }
  if (url.pathname.startsWith("/media/")) return image();
  return undefined;
};

/** Custom React shop: no sitemap, minified links, resized images behind one shared address. */
const nextJs: SampleStore = (url) => {
  if (url.hostname !== "next.example") return undefined;
  const pic = (file: string) =>
    `/_next/image?url=${encodeURIComponent(`/photos/${file}`)}&amp;w=3840&amp;q=75`;
  const card = (slug: string) =>
    `<a class=card href=/products/${slug}><img alt="${slug}" src="${pic(`${slug}-a.jpg`)}"><h3>${slug}</h3></a>`;
  if (url.pathname === "/") {
    return html(`<title>Next Shop</title><nav><a href=/collections/rings>Rings</a></nav>`);
  }
  if (url.pathname === "/collections/rings") {
    return html(`<title>Rings</title>${card("solace")}${card("aurora")}`);
  }
  const slug = url.pathname.match(/^\/products\/([a-z]+)$/)?.[1];
  if (slug) {
    return html(`<title>${slug}</title><h1>${slug}</h1>
      <img src="${pic(`${slug}-a.jpg`)}"><img src="${pic(`${slug}-b.jpg`)}"><img src="${pic(`${slug}-c.jpg`)}">`);
  }
  if (url.pathname.startsWith("/photos/")) return image("binary/octet-stream");
  if (url.pathname === "/_next/image") return image("image/webp");
  return undefined;
};

/** Old custom PHP shop: products told apart only by ?id=, a <base> tag, and http:// images. */
const oldPhp: SampleStore = (url) => {
  if (url.hostname !== "php.example") return undefined;
  if (url.pathname === "/") {
    return html(`<base href="https://php.example/store/"><title>Old Shop</title>
      <a href="list.php?cat=3">Bangles</a>`);
  }
  if (url.pathname === "/store/list.php") {
    return html(`<base href="https://php.example/store/"><title>Bangles</title>
      <a href="item.php?id=1"><img src="pics/1.jpg"></a>
      <a href="item.php?id=2"><img src="pics/2.jpg"></a>`);
  }
  if (url.pathname === "/store/item.php") {
    const id = url.searchParams.get("id");
    return html(`<base href="https://php.example/store/"><title>Bangle ${id}</title><h1>Bangle ${id}</h1>
      <img src="http://php.example/store/pics/${id}.jpg">`);
  }
  if (url.pathname.startsWith("/store/pics/")) return image();
  return undefined;
};

/** Site builder shop whose picture addresses contain commas and whose thumbnails load late. */
const siteBuilder: SampleStore = (url) => {
  if (url.hostname === "static.builder.example") return image("image/jpeg");
  if (url.hostname !== "builder.example") return undefined;
  const cdn = "https://static.builder.example/media";
  const set = (name: string) =>
    `${cdn}/${name}.jpg/v1/fill/w_300,h_300,al_c,q_80/${name}.jpg 300w, ${cdn}/${name}.jpg/v1/fill/w_1200,h_1200,al_c,q_90/${name}.jpg 1200w`;
  if (url.pathname === "/") {
    return html(`<title>Builder</title><nav><a href="/shop">Shop</a></nav>`);
  }
  if (url.pathname === "/shop") {
    return html(`<title>Shop</title>
      <a href="/product-page/luna"><img src="data:image/gif;base64,R0lGODlh" srcset="data:image/gif;base64,R0lGODlh 1w"
        data-srcset="${set("luna")}"></a>
      <div><div style="background-image:url(x.jpg)"></div><a href="/product-page/sol">Sol</a></div>`);
  }
  const slug = url.pathname.match(/^\/product-page\/([a-z]+)$/)?.[1];
  if (slug) return html(`<title>${slug}</title><h1>${slug}</h1><img srcset="${set(slug)}">`);
  return undefined;
};

/**
 * Jewelry shop laid out like grownbrilliance.com: bare domain redirects to www, categories one level
 * deep, products at /name/pid/SKU?tracking, sitemaps named only in robots.txt, a slider that loads
 * late, videos on Vimeo, a pause asked for between visits, and a hidden link meant to catch robots.
 */
const pidJeweler: SampleStore = (url) => {
  const site = "https://www.jeweler.example";
  if (url.hostname === "jeweler.example") return redirect(`${site}${url.pathname}${url.search}`);
  if (url.hostname === "cdn.jeweler.example") return image();
  if (url.hostname !== "www.jeweler.example") return undefined;
  const cdn = "https://cdn.jeweler.example/media";
  const skus: Record<string, string> = {
    "wave-tennis-bracelet-white-gold": "BR1-GW2-7.0",
    "classic-tennis-bracelet-yellow-gold": "BR2-GY2",
    "oval-solitaire-ring-platinum": "RG1-PL2",
  };
  const address = (slug: string) => `${site}/${slug}/pid/${skus[slug]}`;
  const trap = `<a href="${site}/HB1/pid-bait-inv" style="display:none">HB1</a>`;
  const head = `<header><a href="${site}/"><img src="${cdn}/brand-mark.png"></a></header>
    <nav><a href="${site}/bracelets">Bracelets</a><a href="${site}/rings">Rings</a></nav>`;
  const foot = `<footer><a href="${site}/pages/financing">Financing</a><img src="${cdn}/badge.png"></footer>`;
  const card = (slug: string) => {
    const link = `${address(slug)}?customQueryId=q17&amp;category_id=67`;
    return `<div><a href="${link}"><img class="lazy" src="${cdn}/loader.gif" data-src="${cdn}/${slug}-1.jpg" alt=""></a>
      <a href="${link}"><p>${slug.replaceAll("-", " ")}</p></a><span>$3,995</span></div>`;
  };
  const promo = `<div><a href="${site}/in-stock-items?maincategory=Bracelets"><img src="${cdn}/promo.jpg"></a></div>`;
  switch (url.pathname) {
    case "/":
      return html(`<title>Jeweler</title>${head}
        <a href="${site}/bracelets"><img src="${cdn}/tile-bracelets.jpg"><span>Bracelets</span></a>
        <a href="${address("oval-solitaire-ring-platinum")}?category_id=2">Discover the Look</a>${foot}`);
    case "/bracelets":
      return html(`<title>Bracelets</title>${head}${trap}
        ${card("wave-tennis-bracelet-white-gold")}${promo}${card("classic-tennis-bracelet-yellow-gold")}
        <button>View More</button>${foot}`);
    case "/robots.txt":
      return {
        type: "text/plain",
        body: `User-agent: Googlebot\nDisallow: /login\n\nUser-agent: *\nCrawl-delay: 0.05\nDisallow: /*?*\n
          Sitemap: ${site}/sitemapindex.xml\nSitemap: ${site}/blog/post-sitemap1.xml`,
      };
    case "/sitemapindex.xml":
      return xml(`<sitemapindex><sitemap><loc>${site}/sitemap_product_pages_1.xml</loc></sitemap>
        <sitemap><loc>${site}/sitemap_category_static_pages.xml</loc></sitemap></sitemapindex>`);
    case "/sitemap_product_pages_1.xml":
      return urlset(Object.keys(skus).map((slug) => loc(address(slug))));
    case "/sitemap_category_static_pages.xml":
      return urlset(
        ["/", "/bracelets", "/rings", "/bestseller/best-sellers-rings", "/pages/financing"].map(
          (path) => loc(`${site}${path}`),
        ),
      );
  }
  const slug = Object.keys(skus).find((name) => url.pathname === `/${name}/pid/${skus[name]}`);
  if (!slug) return undefined;
  const slide = (n: number) => `<div class="slide"><img data-lazy="${cdn}/${slug}-${n}.jpg"></div>`;
  return html(`<title>${slug}</title>
    <script type="application/ld+json">{"@type":"Product","name":"${slug}","sku":"${skus[slug]}",
      "image":["${cdn}/${slug}-1.jpg"],"offers":{"price":"3995","priceCurrency":"USD"}}</script>
    ${head}${trap}<h1>${slug}</h1>${slide(1)}
    <div class="slide" data-player="https://player.vimeo.com/video/637443181?h=43926a9bac"><img data-lazy="${cdn}/${slug}-2.jpg"></div>
    ${slide(3)}<video><source src="${cdn}/${slug}.mp4" type="video/mp4"></video>
    <h2>You may also like</h2>${card("oval-solitaire-ring-platinum")}${foot}`);
};

/** Store behind a bot check. The app must say so and must not try to get past it. */
const guarded: SampleStore = (url) =>
  url.hostname === "guarded.example"
    ? {
        status: 403,
        type: "text/html",
        headers: { "cf-mitigated": "challenge" },
        body: "<title>Just a moment...</title>",
      }
    : undefined;

/** Bot check that answers 200 as if the page were fine. */
const guardedQuietly: SampleStore = (url) =>
  url.hostname === "quiet.example"
    ? url.pathname === "/"
      ? html(
          `<html><head><META NAME="ROBOTS" CONTENT="NOINDEX"></head><body><iframe src="/_Incapsula_Resource?x=1"></iframe></body></html>`,
        )
      : { status: 404, type: "text/html", body: "" }
    : undefined;

/** Page that is empty until the visitor's browser runs its scripts. */
const scriptOnly: SampleStore = (url) =>
  url.hostname === "script.example" && url.pathname === "/"
    ? html(`<title>App</title><div id="root"></div><script src="/app.js"></script>`)
    : undefined;

const STORES: SampleStore[] = [
  wooWithoutApi,
  wooWithApi,
  magento,
  nextJs,
  oldPhp,
  siteBuilder,
  pidJeweler,
  guarded,
  guardedQuietly,
  scriptOnly,
];

export function answerFromSampleStores(rawUrl: string): Response {
  const url = new URL(rawUrl);
  let page: SamplePage | undefined;
  for (const store of STORES) {
    page = store(url);
    if (page) break;
  }
  page ??= { status: 404, type: "text/html", body: "<title>Not found</title>" };
  const response = new Response((page.body ?? "") as BodyInit, {
    status: page.status ?? 200,
    headers: { ...(page.type ? { "content-type": page.type } : {}), ...page.headers },
  });
  Object.defineProperty(response, "url", { value: url.toString() });
  return response;
}
