import { createFileRoute } from "@tanstack/react-router";

import { assertPublicHttpsUrl, fetchPublicResource } from "@/lib/proxy-security";

// "binary/octet-stream" is what storage buckets such as Amazon S3 send by default.
const ALLOWED_MEDIA_PREFIXES = [
  "image/",
  "video/",
  "application/octet-stream",
  "binary/octet-stream",
];

export const Route = createFileRoute("/api/media")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const rawTarget = url.searchParams.get("url") ?? "";

        let target: URL;
        try {
          target = assertPublicHttpsUrl(rawTarget);
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "Invalid media URL.";
          return Response.json({ error: message }, { status: 400 });
        }

        try {
          const upstream = await fetchPublicResource(target, {
            accept:
              "image/jpeg,image/png,image/heic,image/tiff,video/mp4,video/quicktime,video/*,image/*;q=0.8,*/*;q=0.5",
            timeoutMs: 30_000,
            signal: request.signal,
          });

          if (!upstream.ok || !upstream.body) {
            return Response.json(
              { error: `Media host returned ${upstream.status}.` },
              { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502 },
            );
          }

          const contentType = (
            upstream.headers.get("content-type") ?? "application/octet-stream"
          ).toLowerCase();

          if (!ALLOWED_MEDIA_PREFIXES.some((prefix) => contentType.startsWith(prefix))) {
            return Response.json(
              { error: "Remote URL did not return an image or video asset." },
              { status: 415 },
            );
          }

          const headers = new Headers({
            "Content-Type": contentType,
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
          });
          const contentLength = upstream.headers.get("content-length");
          // A compressed file is unpacked on the way through, so its stated length no longer fits.
          if (contentLength && !upstream.headers.get("content-encoding")) {
            headers.set("Content-Length", contentLength);
          }
          const lastModified = upstream.headers.get("last-modified");
          if (lastModified) {
            headers.set("X-Media-Last-Modified", lastModified);
          }
          const serverHdr = upstream.headers.get("server");
          if (serverHdr) {
            headers.set("X-Media-Server", serverHdr);
          }
          const cdnHdr =
            upstream.headers.get("x-served-by") ??
            upstream.headers.get("via") ??
            upstream.headers.get("x-cache");
          if (cdnHdr) {
            headers.set("X-Media-CDN", cdnHdr);
          }
          const etagHdr = upstream.headers.get("etag");
          if (etagHdr) {
            headers.set("X-Media-ETag", etagHdr);
          }

          return new Response(upstream.body, {
            status: 200,
            headers,
          });
        } catch (cause) {
          const message =
            cause instanceof Error && cause.name === "AbortError"
              ? "The media download timed out."
              : "Could not stream remote media asset.";
          return Response.json({ error: message }, { status: 502 });
        }
      },
    },
  },
});
