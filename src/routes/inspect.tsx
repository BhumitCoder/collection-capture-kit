import { createFileRoute } from "@tanstack/react-router";

import { AppShell } from "@/components/app-shell";
import { ImageInspector } from "@/components/image-inspector";

export type InspectSearchParams = {
  url?: string | undefined;
  name?: string | undefined;
  store?: string | undefined;
  handle?: string | undefined;
};

export const Route = createFileRoute("/inspect")({
  validateSearch: (search: Record<string, unknown>): InspectSearchParams => ({
    url:
      typeof search["url"] === "string" && search["url"].trim() ? search["url"].trim() : undefined,
    name:
      typeof search["name"] === "string" && search["name"].trim()
        ? search["name"].trim()
        : undefined,
    store:
      typeof search["store"] === "string" && search["store"].trim()
        ? search["store"].trim()
        : undefined,
    handle:
      typeof search["handle"] === "string" && search["handle"].trim()
        ? search["handle"].trim()
        : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Image Details & A–Z Forensic Report | Studio Vault" },
      {
        name: "description",
        content:
          "Inspect full A–Z EXIF, XMP editing history, color profiles, file structure, and visual fingerprints locally, then download a PDF audit report or clean metadata-free copies.",
      },
      { property: "og:title", content: "Image Details & A–Z Forensic Report | Studio Vault" },
      {
        property: "og:description",
        content:
          "Audit image metadata and editing history privately on your device, export A–Z PDF reports, and download clean metadata-free copies.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: InspectPage,
});

function InspectPage() {
  const search = Route.useSearch();

  return (
    <AppShell
      activeSection="inspect"
      breadcrumbGroup="Media & Forensics"
      breadcrumbPage="Image Details (A–Z)"
      statusText="Browser-only processing"
    >
      <ImageInspector
        initialUrl={search.url}
        initialName={search.name}
        initialStore={search.store}
        initialProductHandle={search.handle}
      />
    </AppShell>
  );
}
