import { createFileRoute } from "@tanstack/react-router";

import { assertPublicHttpsUrl, fetchPublicResource } from "@/lib/proxy-security";
import { extractMediaFromHtml } from "@/lib/weblink-grabber";

const MAX_HTML_CHARS = 2_500_000;

export const Route = createFileRoute("/api/weblink")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const reqUrl = new URL(request.url);
        const rawTarget = reqUrl.searchParams.get("url") ?? "";

        let target: URL;
        try {
          target = assertPublicHttpsUrl(rawTarget);
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "Invalid web link.";
          return Response.json({ error: message }, { status: 400 });
        }

        try {
          const upstream = await fetchPublicResource(target, {
            accept: "text/html,application/xhtml+xml,image/*,video/*;q=0.9,*/*;q=0.5",
            timeoutMs: 20_000,
            signal: request.signal,
          });

          if (!upstream.ok) {
            return Response.json(
              { error: `Website returned HTTP ${upstream.status}.` },
              { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502 },
            );
          }

          const contentType = (upstream.headers.get("content-type") ?? "").toLowerCase();
          const finalUrl = upstream.url || target.toString();

          if (contentType.startsWith("image/") || contentType.startsWith("video/")) {
            const isVideo = contentType.startsWith("video/");
            const parsedFinal = new URL(finalUrl);
            const filename =
              decodeURIComponent(parsedFinal.pathname.split("/").filter(Boolean).pop() ?? "") ||
              (isVideo ? "media-video.mp4" : "media-image.jpg");
            return Response.json({
              kind: "direct",
              sourceUrl: finalUrl,
              pageTitle: filename.replace(/\.[^.]+$/, "") || parsedFinal.hostname,
              assets: [
                {
                  id: `${isVideo ? "video" : "image"}-1`,
                  url: finalUrl,
                  kind: isVideo ? "video" : "image",
                  filename,
                  label: isVideo ? "Direct Video Link" : "Direct Image Link",
                  sourceTag: "Direct URL",
                },
              ],
            });
          }

          if (
            !contentType.includes("text/html") &&
            !contentType.includes("application/xhtml+xml")
          ) {
            return Response.json(
              { error: "This link did not return a webpage, image, or video." },
              { status: 415 },
            );
          }

          const html = (await upstream.text()).slice(0, MAX_HTML_CHARS);
          const { pageTitle, assets } = extractMediaFromHtml(html, finalUrl);

          return Response.json({
            kind: "webpage",
            sourceUrl: finalUrl,
            pageTitle,
            assets,
          });
        } catch (cause) {
          const message =
            cause instanceof Error && cause.name === "AbortError"
              ? "The website took too long to respond."
              : "Could not read this web link. Check the URL and try again.";
          return Response.json({ error: message }, { status: 502 });
        }
      },
    },
  },
});
