import { createFileRoute } from "@tanstack/react-router";

import {
  classifySitemapUrl,
  extractCollectionProductsFromHtml,
  extractCollectionsFromSiteData,
  extractProductDetailFromHtml,
  isSameSite,
  listSitemapProducts,
  parseSitemapXmlUrls,
  stripTags,
  UNIVERSAL_PAGE_SIZE,
  type UniversalProductSummary,
  type WpStoreCategoryInput,
} from "@/lib/non-shopify-storefront";
import { assertPublicHttpsUrl, fetchPublicResource } from "@/lib/proxy-security";
import { describeStoreRefusal, parseRobotsTxt, type StoreRefusal } from "@/lib/store-access";

const MAX_TEXT_CHARS = 2_500_000;
const MAX_CHILD_SITEMAPS = 6;
const MAX_SITEMAP_URLS = 4_000;

type FetchedText = {
  ok: boolean;
  status: number;
  url: string;
  text: string;
  /** Set when the store turned the app away, in words a person can use. */
  refusal: StoreRefusal | null;
};

/** People often paste http:// addresses. Every request still goes out over HTTPS only. */
function toPublicHttpsUrl(raw: string): URL {
  const trimmed = raw.trim();
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  return assertPublicHttpsUrl(withScheme.replace(/^http:\/\//i, "https://"));
}

async function safeFetchText(
  url: URL,
  options: { accept?: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<FetchedText> {
  try {
    const res = await fetchPublicResource(url, {
      accept: options.accept ?? "text/html,application/xhtml+xml,application/xml,*/*;q=0.8",
      timeoutMs: options.timeoutMs ?? 12_000,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const text = (await res.text()).slice(0, MAX_TEXT_CHARS);
    const refusal = describeStoreRefusal({
      status: res.status,
      html: text,
      mitigated: res.headers.get("cf-mitigated"),
    });
    return {
      ok: res.ok && !refusal,
      status: res.status,
      url: res.url || url.toString(),
      text,
      refusal,
    };
  } catch {
    return { ok: false, status: 502, url: url.toString(), text: "", refusal: null };
  }
}

function storeErrorResponse(page: FetchedText, fallback: string): Response {
  const status = page.status >= 400 && page.status < 600 ? page.status : page.refusal ? 403 : 502;
  const unreachable = page.status === 502 && !page.text;
  return Response.json(
    {
      error:
        page.refusal?.message ??
        (unreachable ? "Could not reach this website. Check the address and try again." : fallback),
      ...(page.refusal
        ? {
            refused: true,
            canRetry: page.refusal.canRetry,
            storeStatus: page.status,
            ...(page.refusal.sign ? { sign: page.refusal.sign } : {}),
          }
        : {}),
    },
    { status },
  );
}

type SitemapUrls = {
  pageUrls: string[];
  productUrls: string[];
  categoryUrls: string[];
  crawlDelaySeconds: number;
};

async function readSitemaps(origin: string): Promise<SitemapUrls> {
  const readXml = async (rawUrl: string) => {
    try {
      const res = await safeFetchText(toPublicHttpsUrl(rawUrl), {
        accept: "application/xml,text/xml,*/*;q=0.8",
        timeoutMs: 8_000,
      });
      return res.ok ? parseSitemapXmlUrls(res.text) : null;
    } catch {
      return null;
    }
  };

  const [robotsRes, mainSitemap] = await Promise.all([
    safeFetchText(assertPublicHttpsUrl(`${origin}/robots.txt`), {
      accept: "text/plain,*/*;q=0.8",
      timeoutMs: 5_000,
    }),
    readXml(`${origin}/sitemap.xml`),
  ]);
  const robots = parseRobotsTxt(robotsRes.ok ? robotsRes.text : "");

  const pageUrls: string[] = [];
  const productUrls: string[] = [];
  const categoryUrls: string[] = [];
  const collect = (sitemapUrl: string, parsed: ReturnType<typeof parseSitemapXmlUrls>) => {
    const kind = classifySitemapUrl(sitemapUrl);
    if (kind === "product") productUrls.push(...parsed.pageUrls);
    else if (kind === "category") categoryUrls.push(...parsed.pageUrls);
    else pageUrls.push(...parsed.pageUrls);
    productUrls.push(...parsed.flatProductUrls);
  };

  const children: string[] = [];
  const isEmpty = (parsed: ReturnType<typeof parseSitemapXmlUrls> | null) =>
    !parsed || (parsed.pageUrls.length === 0 && parsed.sitemapIndexUrls.length === 0);

  if (mainSitemap && !isEmpty(mainSitemap)) {
    collect(`${origin}/sitemap.xml`, mainSitemap);
    children.push(...mainSitemap.sitemapIndexUrls);
  } else {
    // The store may keep its sitemap elsewhere. robots.txt names the place, so it goes first.
    const named = robots.sitemaps.filter((url) => isSameSite(url, origin));
    const indexes = named.filter((url) => /index/i.test(url)).slice(0, 2);
    const guesses = [`${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`];
    for (const candidate of indexes.length > 0 ? indexes : named.length > 0 ? [] : guesses) {
      const parsed = await readXml(candidate);
      if (!parsed || isEmpty(parsed)) continue;
      collect(candidate, parsed);
      children.push(...parsed.sitemapIndexUrls);
      break;
    }
    if (children.length === 0 && pageUrls.length === 0) children.push(...named);
  }

  const rank = { category: 3, product: 2, other: 1, editorial: 0 };
  const chosen = Array.from(new Set(children))
    .filter((url) => isSameSite(url, origin))
    .map((url) => ({ url, rank: rank[classifySitemapUrl(url)] }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, MAX_CHILD_SITEMAPS);
  const parsedChildren = await Promise.all(chosen.map(({ url }) => readXml(url)));
  parsedChildren.forEach((parsed, index) => {
    const url = chosen[index]?.url;
    if (parsed && url) collect(url, parsed);
  });

  const unique = (urls: string[]) => Array.from(new Set(urls)).slice(0, MAX_SITEMAP_URLS);
  return {
    pageUrls: unique(pageUrls),
    productUrls: unique(productUrls),
    categoryUrls: unique(categoryUrls),
    crawlDelaySeconds: robots.crawlDelaySeconds,
  };
}

const SITEMAP_CACHE_MS = 5 * 60_000;
const SITEMAP_CACHE_STORES = 20;
const sitemapCache = new Map<string, { readAt: number; urls: Promise<SitemapUrls> }>();

/** Paging through a store asks for its sitemaps again and again, so keep them for a few minutes. */
function getSitemaps(origin: string): Promise<SitemapUrls> {
  const cached = sitemapCache.get(origin);
  if (cached && Date.now() - cached.readAt < SITEMAP_CACHE_MS) return cached.urls;
  // One visitor's cancelled request must not spoil the shared copy, so no signal is passed on.
  const urls = readSitemaps(origin).then((result) => {
    const found = result.pageUrls.length + result.productUrls.length + result.categoryUrls.length;
    if (found === 0) sitemapCache.delete(origin);
    return result;
  });
  sitemapCache.set(origin, { readAt: Date.now(), urls });
  const oldest = sitemapCache.keys().next().value;
  if (sitemapCache.size > SITEMAP_CACHE_STORES && oldest) sitemapCache.delete(oldest);
  return urls;
}

async function fetchWpStoreCategories(
  origin: string,
  signal?: AbortSignal,
): Promise<WpStoreCategoryInput[]> {
  try {
    const endpoint = assertPublicHttpsUrl(
      `${origin}/wp-json/wc/store/v1/products/categories?per_page=100`,
    );
    const res = await safeFetchText(endpoint, {
      accept: "application/json",
      timeoutMs: 5_000,
      ...(signal ? { signal } : {}),
    });
    if (!res.ok || !res.text.trimStart().startsWith("[")) return [];
    const parsed = JSON.parse(res.text) as unknown;
    return Array.isArray(parsed) ? (parsed as WpStoreCategoryInput[]) : [];
  } catch {
    return [];
  }
}

/** A page with scripts but almost no words is still waiting for a browser to fill it in. */
function isBuiltByScripts(html: string): boolean {
  if (!/<script\b/i.test(html)) return false;
  const withoutCode = html.replace(/<(script|style|head|noscript)\b[\s\S]*?<\/\1>/gi, " ");
  return stripTags(withoutCode).length < 200;
}

export const Route = createFileRoute("/api/non-shopify")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const reqUrl = new URL(request.url);
        const type = reqUrl.searchParams.get("type") ?? "collections";
        const rawUrl = reqUrl.searchParams.get("url") ?? "";

        let target: URL;
        try {
          target = toPublicHttpsUrl(rawUrl);
        } catch (cause) {
          return Response.json(
            { error: cause instanceof Error ? cause.message : "Invalid website URL." },
            { status: 400 },
          );
        }

        if (type === "collections") {
          const [pageRes, firstWpCats, firstSitemaps] = await Promise.all([
            safeFetchText(target, { timeoutMs: 15_000, signal: request.signal }),
            fetchWpStoreCategories(target.origin, request.signal),
            getSitemaps(target.origin),
          ]);
          let wpCats = firstWpCats;
          let sitemaps = firstSitemaps;
          const countUrls = () =>
            sitemaps.pageUrls.length + sitemaps.productUrls.length + sitemaps.categoryUrls.length;

          // The address may lead elsewhere, such as store.com to www.store.com. Work from there on.
          const origin = pageRes.ok ? new URL(pageRes.url).origin : target.origin;
          if (!isSameSite(origin, target.origin) && wpCats.length === 0 && countUrls() === 0) {
            [wpCats, sitemaps] = await Promise.all([
              fetchWpStoreCategories(origin, request.signal),
              getSitemaps(origin),
            ]);
          }

          if (!pageRes.ok && wpCats.length === 0 && countUrls() === 0) {
            return storeErrorResponse(
              pageRes,
              `Website returned HTTP ${pageRes.status}. Check the URL and try again.`,
            );
          }

          const discovery = extractCollectionsFromSiteData({
            origin,
            targetUrl: pageRes.ok ? pageRes.url : target.toString(),
            html: pageRes.ok ? pageRes.text : "",
            sitemapUrls: sitemaps.pageUrls,
            sitemapProductUrls: sitemaps.productUrls,
            sitemapCategoryUrls: sitemaps.categoryUrls,
            wpCategories: wpCats,
          });

          let directProducts: UniversalProductSummary[] | undefined;
          if (discovery.initialProductUrl && pageRes.ok) {
            const detail = extractProductDetailFromHtml({
              html: pageRes.text,
              productUrl: discovery.initialProductUrl,
            });
            directProducts = [
              {
                id: detail.id,
                title: detail.title,
                handle: detail.handle,
                url: detail.url,
                collectionHandle: discovery.initialCollectionHandle ?? "catalog-page",
                product_type: detail.type,
                vendor: detail.vendor,
                priceText: detail.priceText,
                priceCents: detail.price,
                images: detail.images.slice(0, 1).map((img) => ({
                  src: img.url,
                  alt: img.alt ?? detail.title,
                })),
              },
            ];
          }

          return Response.json({
            engine: discovery.engine,
            origin,
            siteTitle: discovery.siteTitle,
            collections: discovery.collections,
            initialCollectionHandle: discovery.initialCollectionHandle,
            initialProductUrl: discovery.initialProductUrl,
            ...(directProducts ? { directProducts } : {}),
            ...(pageRes.refusal ? { pageRefusal: pageRes.refusal.message } : {}),
            ...(sitemaps.crawlDelaySeconds > 0
              ? { crawlDelaySeconds: sitemaps.crawlDelaySeconds }
              : {}),
          });
        }

        if (type === "products") {
          const handle = (reqUrl.searchParams.get("handle") ?? "").trim();
          const collectionUrlRaw = reqUrl.searchParams.get("collectionUrl") ?? target.toString();
          const page = Math.max(
            1,
            Number.parseInt(reqUrl.searchParams.get("page") ?? "1", 10) || 1,
          );

          // WooCommerce Store API branch
          if (handle.startsWith("wc:")) {
            const catId = handle.slice(3);
            if (!/^\d+$/.test(catId)) {
              return Response.json({ error: "Invalid WooCommerce category ID." }, { status: 400 });
            }
            const wcEndpoint = assertPublicHttpsUrl(
              `${target.origin}/wp-json/wc/store/v1/products?category=${catId}&per_page=${UNIVERSAL_PAGE_SIZE}&page=${page}`,
            );
            const wcRes = await safeFetchText(wcEndpoint, {
              accept: "application/json",
              timeoutMs: 12_000,
              signal: request.signal,
            });
            if (!wcRes.ok) {
              return storeErrorResponse(wcRes, `Store returned HTTP ${wcRes.status}.`);
            }
            let rawItems: Array<Record<string, unknown>>;
            try {
              rawItems = JSON.parse(wcRes.text) as Array<Record<string, unknown>>;
            } catch {
              return Response.json(
                { error: "The store's product list could not be read." },
                { status: 502 },
              );
            }
            const products: UniversalProductSummary[] = rawItems.map((item) => {
              const rawImages = Array.isArray(item["images"])
                ? (item["images"] as Array<Record<string, unknown>>)
                : [];
              const prices = item["prices"] as Record<string, unknown> | undefined;
              const priceVal = Number.parseInt(String(prices?.["price"] ?? "0"), 10) || null;
              const permalink = String(item["permalink"] ?? target.origin).replace(
                /^http:\/\//i,
                "https://",
              );
              const title = stripTags(String(item["name"] ?? "Product"));
              return {
                id: String(item["id"] ?? permalink),
                title,
                handle: String(item["slug"] ?? "product"),
                url: permalink,
                collectionHandle: handle,
                priceCents: priceVal,
                images: rawImages
                  .filter((img) => typeof img["src"] === "string")
                  .map((img) => ({
                    src: String(img["src"]).replace(/^http:\/\//i, "https://"),
                    alt: typeof img["alt"] === "string" && img["alt"] ? img["alt"] : title,
                  })),
              };
            });
            return Response.json({
              products,
              hasMore: products.length === UNIVERSAL_PAGE_SIZE,
            });
          }

          let colUrl: URL;
          try {
            colUrl = toPublicHttpsUrl(collectionUrlRaw);
          } catch {
            colUrl = target;
          }

          // The store's own full list beats whatever its home page happens to feature.
          if (handle === "all-products") {
            const sitemaps = await getSitemaps(target.origin);
            const listed = listSitemapProducts({
              collectionHandle: handle,
              collectionUrl: colUrl.toString(),
              sitemapUrls: sitemaps.pageUrls,
              sitemapProductUrls: sitemaps.productUrls,
              page,
            });
            if (listed.products.length > 0 || page > 1) return Response.json(listed);
          }

          // Prefer the store's own link to the next page; guess the address only without one.
          const nextUrlRaw = reqUrl.searchParams.get("pageUrl");
          let pageUrl = colUrl;
          let isGuess = false;
          if (page > 1) {
            if (nextUrlRaw && isSameSite(nextUrlRaw, colUrl.toString())) {
              pageUrl = toPublicHttpsUrl(nextUrlRaw);
            } else {
              isGuess = true;
              pageUrl = new URL(colUrl.toString());
              pageUrl.pathname = `${colUrl.pathname.replace(/\/+$/, "")}/page/${page}/`;
            }
          }

          let colRes = await safeFetchText(pageUrl, {
            timeoutMs: 15_000,
            signal: request.signal,
          });
          // Try `?page=N` query pagination if `/page/N/` returned 404
          if (isGuess && !colRes.ok && !colRes.refusal) {
            const qUrl = new URL(colUrl.toString());
            qUrl.searchParams.set("page", String(page));
            colRes = await safeFetchText(assertPublicHttpsUrl(qUrl.toString()), {
              timeoutMs: 15_000,
              signal: request.signal,
            });
          }

          const sitemaps = await getSitemaps(target.origin);
          const parsed = extractCollectionProductsFromHtml({
            html: colRes.ok ? colRes.text : "",
            pageUrl: colRes.ok ? colRes.url : colUrl.toString(),
            collectionHandle: handle || "catalog",
            sitemapUrls: sitemaps.pageUrls,
            sitemapProductUrls: sitemaps.productUrls,
            page,
          });

          if (parsed.products.length === 0 && page === 1) {
            if (!colRes.ok) {
              return storeErrorResponse(colRes, `This category returned HTTP ${colRes.status}.`);
            }
            if (isBuiltByScripts(colRes.text)) {
              return Response.json(
                {
                  error:
                    "This page only fills in its products inside a visitor's browser, so the app can't see them. Try a product link instead.",
                },
                { status: 422 },
              );
            }
          }

          return Response.json(parsed);
        }

        if (type === "product") {
          const prodRes = await safeFetchText(target, {
            timeoutMs: 15_000,
            signal: request.signal,
          });
          if (!prodRes.ok) {
            return storeErrorResponse(prodRes, `Product page returned HTTP ${prodRes.status}.`);
          }
          const detail = extractProductDetailFromHtml({
            html: prodRes.text,
            productUrl: prodRes.url || target.toString(),
          });
          return Response.json(detail);
        }

        return Response.json({ error: "Unsupported non-shopify action type." }, { status: 400 });
      },
    },
  },
});
