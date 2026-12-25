import { createFileRoute } from "@tanstack/react-router";

import {
  extractCollectionProductsFromHtml,
  extractCollectionsFromSiteData,
  extractProductDetailFromHtml,
  parseSitemapXmlUrls,
  UNIVERSAL_PAGE_SIZE,
  type UniversalProductSummary,
  type WpStoreCategoryInput,
} from "@/lib/non-shopify-storefront";
import { assertPublicHttpsUrl, fetchPublicResource } from "@/lib/proxy-security";

const MAX_TEXT_CHARS = 2_500_000;

async function safeFetchText(
  url: URL,
  options: { accept?: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<{ ok: boolean; status: number; url: string; contentType: string; text: string }> {
  try {
    const res = await fetchPublicResource(url, {
      accept: options.accept ?? "text/html,application/xhtml+xml,application/xml,*/*;q=0.8",
      timeoutMs: options.timeoutMs ?? 12_000,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const text = (await res.text()).slice(0, MAX_TEXT_CHARS);
    return { ok: res.ok, status: res.status, url: res.url || url.toString(), contentType, text };
  } catch {
    return { ok: false, status: 502, url: url.toString(), contentType: "", text: "" };
  }
}

async function discoverSitemapProductUrls(origin: string, signal?: AbortSignal): Promise<string[]> {
  const candidates = [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`];
  const discovered: string[] = [];

  for (const cand of candidates) {
    let parsed: URL;
    try {
      parsed = assertPublicHttpsUrl(cand);
    } catch {
      continue;
    }
    const res = await safeFetchText(parsed, {
      accept: "application/xml,text/xml,*/*;q=0.8",
      timeoutMs: 8_000,
      ...(signal ? { signal } : {}),
    });
    if (!res.ok || !res.text.includes("<")) continue;

    const firstPass = parseSitemapXmlUrls(res.text);
    discovered.push(...firstPass.pageUrls);

    // Prioritize product/catalog/category sitemaps in index, capping fan-out at 4
    const subMaps = firstPass.sitemapIndexUrls
      .filter((u) => {
        try {
          return assertPublicHttpsUrl(u).origin === origin;
        } catch {
          return false;
        }
      })
      .sort((a, b) => {
        const score = (urlStr: string) =>
          /product|shop|catalog|store|collection|category/i.test(urlStr)
            ? 2
            : /page|post|blog|journal|story|stories/i.test(urlStr)
              ? 0
              : 1;
        return score(b) - score(a);
      })
      .slice(0, 4);

    if (subMaps.length > 0) {
      const subResults = await Promise.all(
        subMaps.map(async (subUrl) => {
          try {
            const subRes = await safeFetchText(assertPublicHttpsUrl(subUrl), {
              accept: "application/xml,text/xml,*/*;q=0.8",
              timeoutMs: 8_000,
              ...(signal ? { signal } : {}),
            });
            if (!subRes.ok) return [];
            return parseSitemapXmlUrls(subRes.text).pageUrls;
          } catch {
            return [];
          }
        }),
      );
      for (const batch of subResults) {
        discovered.push(...batch);
      }
    }
    if (discovered.length > 0) break;
  }

  return Array.from(new Set(discovered)).slice(0, 4000);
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

export const Route = createFileRoute("/api/non-shopify")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const reqUrl = new URL(request.url);
        const type = reqUrl.searchParams.get("type") ?? "collections";
        const rawUrl = reqUrl.searchParams.get("url") ?? "";

        let target: URL;
        try {
          target = assertPublicHttpsUrl(rawUrl.includes("://") ? rawUrl : `https://${rawUrl}`);
        } catch (cause) {
          return Response.json(
            { error: cause instanceof Error ? cause.message : "Invalid website URL." },
            { status: 400 },
          );
        }

        if (type === "collections") {
          const [pageRes, wpCats, sitemapUrls] = await Promise.all([
            safeFetchText(target, { timeoutMs: 15_000, signal: request.signal }),
            fetchWpStoreCategories(target.origin, request.signal),
            discoverSitemapProductUrls(target.origin, request.signal),
          ]);

          if (!pageRes.ok && wpCats.length === 0 && sitemapUrls.length === 0) {
            return Response.json(
              {
                error: `Website returned HTTP ${pageRes.status}. Check the URL and try again.`,
              },
              { status: pageRes.status >= 400 && pageRes.status < 600 ? pageRes.status : 502 },
            );
          }

          const discovery = extractCollectionsFromSiteData({
            origin: target.origin,
            targetUrl: pageRes.ok ? pageRes.url : target.toString(),
            html: pageRes.text,
            sitemapUrls,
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
            origin: target.origin,
            siteTitle: discovery.siteTitle,
            collections: discovery.collections,
            initialCollectionHandle: discovery.initialCollectionHandle,
            initialProductUrl: discovery.initialProductUrl,
            ...(directProducts ? { directProducts } : {}),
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
              return Response.json(
                { error: `Store returned HTTP ${wcRes.status}.` },
                { status: 502 },
              );
            }
            const rawItems = JSON.parse(wcRes.text) as Array<Record<string, unknown>>;
            const products: UniversalProductSummary[] = rawItems.map((item) => {
              const rawImages = Array.isArray(item["images"])
                ? (item["images"] as Array<Record<string, unknown>>)
                : [];
              const prices = item["prices"] as Record<string, unknown> | undefined;
              const priceVal = Number.parseInt(String(prices?.["price"] ?? "0"), 10) || null;
              const permalink = String(item["permalink"] ?? target.origin);
              return {
                id: String(item["id"] ?? permalink),
                title: String(item["name"] ?? "Product"),
                handle: String(item["slug"] ?? "product"),
                url: permalink,
                collectionHandle: handle,
                priceCents: priceVal,
                images: rawImages
                  .filter((img) => typeof img["src"] === "string")
                  .map((img) => ({
                    src: String(img["src"]),
                    alt: typeof img["alt"] === "string" ? img["alt"] : String(item["name"] ?? ""),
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
            colUrl = assertPublicHttpsUrl(collectionUrlRaw);
          } catch {
            colUrl = target;
          }

          let pageUrl = colUrl;
          if (page > 1) {
            const baseNoSlash = colUrl.toString().replace(/\/+$/, "");
            pageUrl = assertPublicHttpsUrl(`${baseNoSlash}/page/${page}/`);
          }

          let colRes = await safeFetchText(pageUrl, {
            timeoutMs: 15_000,
            signal: request.signal,
          });
          // Try `?page=N` query pagination if `/page/N/` returned 404
          if (page > 1 && !colRes.ok) {
            const qUrl = new URL(colUrl.toString());
            qUrl.searchParams.set("page", String(page));
            colRes = await safeFetchText(assertPublicHttpsUrl(qUrl.toString()), {
              timeoutMs: 15_000,
              signal: request.signal,
            });
          }

          let sitemapUrls: string[] = [];
          let parsed = colRes.ok
            ? extractCollectionProductsFromHtml({
                html: colRes.text,
                pageUrl: colRes.url,
                collectionHandle: handle || "catalog",
                page,
              })
            : { products: [], hasMore: false };

          if (parsed.products.length === 0) {
            sitemapUrls = await discoverSitemapProductUrls(target.origin, request.signal);
            parsed = extractCollectionProductsFromHtml({
              html: colRes.ok ? colRes.text : "",
              pageUrl: colUrl.toString(),
              collectionHandle: handle || "catalog",
              sitemapUrls,
              page,
            });
          }

          return Response.json({
            products: parsed.products,
            hasMore: parsed.hasMore,
          });
        }

        if (type === "product") {
          const prodRes = await safeFetchText(target, {
            timeoutMs: 15_000,
            signal: request.signal,
          });
          if (!prodRes.ok) {
            return Response.json(
              { error: `Product page returned HTTP ${prodRes.status}.` },
              { status: prodRes.status >= 400 && prodRes.status < 600 ? prodRes.status : 502 },
            );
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
