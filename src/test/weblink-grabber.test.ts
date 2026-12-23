import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createWeblinkArchive,
  extractMediaFromHtml,
  type WeblinkScanResult,
} from "@/lib/weblink-grabber";
import { FULL_CLEAN_OPTIONS } from "@/lib/shopify-storefront";

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe("weblink media grabber & custom folder export", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts images, videos, srcset highest resolution, OpenGraph, and JSON-LD media from HTML", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Bridal Jewelry Showcase &amp; Campaign</title>
          <meta property="og:image" content="https://cdn.example.com/hero-og.jpg" />
          <meta property="og:video" content="/videos/campaign-hero.mp4" />
          <script type="application/ld+json">
            {"@type":"Product","image":["https://cdn.example.com/jsonld-ring.webp"],"video":{"@type":"VideoObject","contentUrl":"https://cdn.example.com/runway.mov"}}
          </script>
        </head>
        <body>
          <img src="/thumb.jpg" srcset="/ring-400.jpg 400w, /ring-1600.jpg 1600w" />
          <img src="https://tracker.example.com/1x1.gif" width="1" height="1" />
          <img src="http://insecure.example.com/skip.jpg" />
          <video poster="/poster.jpg">
            <source src="/clip.webm" type="video/webm" />
          </video>
        </body>
      </html>
    `;

    const extracted = extractMediaFromHtml(html, "https://www.example.com/collections/bridal");
    expect(extracted.pageTitle).toBe("Bridal Jewelry Showcase & Campaign");
    const urls = extracted.assets.map((item) => item.url);
    expect(urls).toContain("https://cdn.example.com/hero-og.jpg");
    expect(urls).toContain("https://www.example.com/videos/campaign-hero.mp4");
    expect(urls).toContain("https://www.example.com/ring-1600.jpg");
    expect(urls).toContain("https://www.example.com/clip.webm");
    expect(urls).toContain("https://cdn.example.com/runway.mov");
    expect(urls).toContain("https://cdn.example.com/jsonld-ring.webp");
    expect(urls.some((u) => u.includes("1x1.gif"))).toBe(false);
    expect(urls.some((u) => u.startsWith("http://"))).toBe(false);

    const videoKinds = extracted.assets.filter((item) => item.kind === "video");
    expect(videoKinds.length).toBeGreaterThanOrEqual(3);
  });

  it("packages selected images and videos into the exact custom named folder inside the ZIP", async () => {
    const cleanJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0xff, 0xd9]);
    const webmBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith(".webm")) {
        return new Response(webmBytes, {
          status: 200,
          headers: { "Content-Type": "video/webm" },
        });
      }
      return new Response(cleanJpeg, {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      });
    });

    const scan: WeblinkScanResult = {
      kind: "webpage",
      sourceUrl: "https://example.com/lookbook",
      pageTitle: "Autumn Lookbook",
      assets: [
        {
          id: "img-1",
          url: "https://cdn.example.com/look-01.jpg",
          kind: "image",
          filename: "look-01.jpg",
          label: "Image 1",
          sourceTag: "Page Image",
        },
        {
          id: "vid-1",
          url: "https://cdn.example.com/catwalk.webm",
          kind: "video",
          filename: "catwalk.webm",
          label: "Video 1",
          sourceTag: "HTML5 Video",
        },
      ],
    };

    const { blob, folderName, result } = await createWeblinkArchive(
      scan,
      scan.assets,
      () => {},
      undefined,
      {
        ...FULL_CLEAN_OPTIONS,
        customFolderName: "My Weblink Folder 2026",
      },
    );

    expect(folderName).toBe("My Weblink Folder 2026");
    expect(result.files).toBe(2);
    expect(result.cleanedImages).toBe(2);

    const archive = await JSZip.loadAsync(await readBlobAsArrayBuffer(blob));
    const paths = Object.keys(archive.files).filter((name) => !archive.files[name]?.dir);
    expect(paths).toContain("My Weblink Folder 2026/images/image-01.jpg");
    expect(paths).toContain("My Weblink Folder 2026/videos/video-02.webm");
  });
});
