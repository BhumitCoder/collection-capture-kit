import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertPublicHttpsUrl,
  buildShopifyProxyTarget,
  fetchPublicResource,
} from "@/lib/proxy-security";
import { describeStoreRefusal, parseRobotsTxt } from "@/lib/store-access";
import { Route as MediaRoute } from "@/routes/api/media";

describe("proxy SSRF and URL validation", () => {
  it("allows valid public HTTPS storefront and CDN URLs", () => {
    expect(assertPublicHttpsUrl("https://stienhardt.com/collections.json").hostname).toBe(
      "stienhardt.com",
    );
    expect(assertPublicHttpsUrl("https://cdn.shopify.com/s/files/1/photo.jpg").hostname).toBe(
      "cdn.shopify.com",
    );
  });

  it("blocks non-HTTPS protocols, credentials, non-standard ports, and private hosts", () => {
    const blocked = [
      "http://stienhardt.com/collections.json",
      "file:///etc/passwd",
      "https://user:pass@stienhardt.com/",
      "https://stienhardt.com:8443/",
      "https://localhost/collections.json",
      "https://127.0.0.1/collections.json",
      "https://10.0.0.1/collections.json",
      "https://172.16.0.5/collections.json",
      "https://192.168.1.1/collections.json",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/",
      "https://[fe80::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://2130706433/",
      "https://internal.local/",
    ];

    for (const candidate of blocked) {
      expect(() => assertPublicHttpsUrl(candidate), candidate).toThrow();
    }
  });

  it("builds valid Shopify JSON proxy targets and rejects malformed handles", () => {
    expect(
      buildShopifyProxyTarget({ store: "stienhardt.com", type: "collections", page: "2" }).href,
    ).toBe("https://stienhardt.com/collections.json?limit=250&page=2");

    expect(
      buildShopifyProxyTarget({
        store: "https://stienhardt.com/collections/rings",
        type: "products",
        handle: "diamond-rings",
        page: "3",
        limit: "24",
      }).href,
    ).toBe("https://stienhardt.com/collections/diamond-rings/products.json?limit=24&page=3");

    expect(
      buildShopifyProxyTarget({
        store: "https://stienhardt.com",
        type: "product",
        handle: "oval-solitaire",
      }).href,
    ).toBe("https://stienhardt.com/products/oval-solitaire.js");

    expect(() =>
      buildShopifyProxyTarget({
        store: "https://stienhardt.com",
        type: "product",
        handle: "../admin",
      }),
    ).toThrow("Invalid Shopify handle.");
  });
});

describe("redirects from remote hosts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const redirectTo = (location: string) =>
    vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        String(input).endsWith("/start")
          ? new Response(null, { status: 301, headers: { location } })
          : new Response("ok"),
      );

  it("follows an http:// redirect over HTTPS, never over plain HTTP", async () => {
    const calls = redirectTo("http://www.shop.example/home");
    const res = await fetchPublicResource(new URL("https://shop.example/start"));
    expect(await res.text()).toBe("ok");
    expect(calls.mock.calls.map(([url]) => String(url))).toEqual([
      "https://shop.example/start",
      "https://www.shop.example/home",
    ]);
  });

  it("still refuses redirects to private, internal and odd-port addresses", async () => {
    for (const location of [
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost/",
      "http://10.0.0.5/",
      "http://shop.example:8080/",
      "ftp://shop.example/file",
    ]) {
      const calls = redirectTo(location);
      await expect(
        fetchPublicResource(new URL("https://shop.example/start")),
        location,
      ).rejects.toThrow();
      expect(calls).toHaveBeenCalledTimes(1);
      vi.restoreAllMocks();
    }
  });
});

describe("/api/media", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const getMedia = async (headers: Record<string, string>) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("bytes", { headers }));
    const options = MediaRoute.options as unknown as {
      server: { handlers: { GET: (ctx: { request: Request }) => Promise<Response> } };
    };
    return options.server.handlers.GET({
      request: new Request("https://vault.example/api/media?url=https://shop.example/a.jpg"),
    });
  };

  it("accepts files from storage buckets and still refuses web pages", async () => {
    expect((await getMedia({ "content-type": "binary/octet-stream" })).status).toBe(200);
    expect((await getMedia({ "content-type": "text/html" })).status).toBe(415);
  });

  it("does not repeat the length of a compressed file, which no longer fits once unpacked", async () => {
    const packed = await getMedia({
      "content-type": "image/jpeg",
      "content-length": "3",
      "content-encoding": "gzip",
    });
    expect(packed.headers.get("content-length")).toBeNull();
    const plain = await getMedia({ "content-type": "image/jpeg", "content-length": "5" });
    expect(plain.headers.get("content-length")).toBe("5");
  });
});

describe("store access rules", () => {
  it("reads the pause and sitemaps from robots.txt, using the group meant for this app", () => {
    const robots = parseRobotsTxt(
      "User-agent: Bingbot\nCrawl-delay: 1\n\nUser-agent: other\nUser-agent: *\nCrawl-delay: 10 # slow\nDisallow: /cart\nSitemap: https://shop.example/map.xml",
    );
    expect(robots).toEqual({ sitemaps: ["https://shop.example/map.xml"], crawlDelaySeconds: 10 });
    expect(parseRobotsTxt("User-agent: Bingbot\nCrawl-delay: 5").crawlDelaySeconds).toBe(0);
    expect(parseRobotsTxt("<html>not found</html>").sitemaps).toEqual([]);
  });

  it("tells a refusal from a normal page that merely uses a protection service", () => {
    const shop = `<title>Rings</title>${"<p>Oval ring</p>".repeat(3000)}<script src="https://ct.captcha-delivery.com/c.js"></script>`;
    expect(describeStoreRefusal({ status: 200, html: shop })).toBeNull();
    expect(describeStoreRefusal({ status: 404, html: "" })).toBeNull();
    expect(describeStoreRefusal({ status: 429, html: "" })?.message).toMatch(/Wait a few minutes/);
    expect(describeStoreRefusal({ status: 401, html: "" })?.message).toMatch(/needs a login/);
    expect(
      describeStoreRefusal({ status: 503, html: "<title>Just a moment...</title>" })?.message,
    ).toMatch(/automatic visitors/);
  });
});
