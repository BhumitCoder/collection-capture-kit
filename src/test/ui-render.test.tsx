import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lockVaultSession } from "@/lib/vault-auth";
import { routeTree } from "@/routeTree.gen";

describe("Studio Vault pages", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem("studio-vault-store-address");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders the catalog error banner even when no collection is active", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Store unavailable for testing." }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Store unavailable for testing.");
    });
  });

  it("renders the /inspect route cleanly without hook errors", async () => {
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/inspect"] }),
    });

    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /Image & video details · clean copies/i }),
      ).toBeInTheDocument();
    });
  });

  it("renders and toggles the Clean A–Z ZIP export option in the catalog dock", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("type=collections")) {
        return new Response(
          JSON.stringify({
            collections: [
              {
                id: 1,
                title: "Engagement Rings",
                handle: "engagement-rings",
                products_count: 1,
                image: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          products: [
            {
              id: 101,
              title: "Emerald Solitaire",
              handle: "emerald-solitaire",
              vendor: "Studio",
              images: [{ src: "https://cdn.shopify.com/s/files/1/ring.jpg" }],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(screen.getByText("Emerald Solitaire")).toBeInTheDocument();
    });

    // Clean A-Z toggle is available and enabled by default in the download bar
    const cleanSwitch = screen.getByRole("switch", { name: /Clean A–Z/i });
    expect(cleanSwitch).toHaveAttribute("aria-checked", "true");

    // Clicking toggles Clean A-Z off
    fireEvent.click(cleanSwitch);
    expect(cleanSwitch).toHaveAttribute("aria-checked", "false");

    // Clicking again restores Clean A-Z on
    fireEvent.click(cleanSwitch);
    expect(cleanSwitch).toHaveAttribute("aria-checked", "true");

    // Selecting a product shows the selected dock with the Clean A-Z option still synced
    fireEvent.click(screen.getByRole("button", { name: /Select Emerald Solitaire/i }));
    await waitFor(() => {
      expect(screen.getByText(/Download selected/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("switch", { name: /Clean A–Z/i })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("loads a newly entered store and keeps it selected instead of refreshing the default store", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const requestUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(requestUrl, window.location.origin);
      const requestedStore = url.searchParams.get("store");

      if (url.searchParams.get("type") === "collections") {
        const isCustomStore = requestedStore === "https://example-jeweler.myshopify.com";
        return new Response(
          JSON.stringify({
            collections: [
              {
                id: isCustomStore ? 2 : 1,
                title: isCustomStore ? "Custom Store Rings" : "Default Store Rings",
                handle: isCustomStore ? "custom-store-rings" : "default-store-rings",
                products_count: 1,
                image: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      const isCustomStore = requestedStore === "https://example-jeweler.myshopify.com";
      return new Response(
        JSON.stringify({
          products: [
            {
              id: isCustomStore ? 202 : 101,
              title: isCustomStore ? "Custom Store Ring" : "Default Store Ring",
              handle: isCustomStore ? "custom-store-ring" : "default-store-ring",
              vendor: "Studio",
              images: [],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    const { unmount } = render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(screen.getByText("Default Store Ring")).toBeInTheDocument();
    });

    const collectionRequestCount = (storeUrl: string) =>
      fetchMock.mock.calls.filter(([input]) => {
        const requestUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const url = new URL(requestUrl, window.location.origin);
        return (
          url.searchParams.get("store") === storeUrl &&
          url.searchParams.get("type") === "collections"
        );
      }).length;
    const defaultCollectionRequestsBeforeSwitch = collectionRequestCount("https://stienhardt.com");

    fireEvent.change(screen.getByLabelText("STORE ADDRESS"), {
      target: { value: "example-jeweler.myshopify.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load store" }));

    await waitFor(() => {
      expect(screen.getByText("Custom Store Ring")).toBeInTheDocument();
    });

    expect(screen.getByLabelText("STORE ADDRESS")).toHaveValue(
      "https://example-jeweler.myshopify.com",
    );
    expect(collectionRequestCount("https://stienhardt.com")).toBe(
      defaultCollectionRequestsBeforeSwitch,
    );
    expect(collectionRequestCount("https://example-jeweler.myshopify.com")).toBe(1);
    expect(window.localStorage.getItem("studio-vault-store-address")).toBe(
      "https://example-jeweler.myshopify.com",
    );

    unmount();
    const refreshedRouter = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={refreshedRouter} />);

    await waitFor(() => {
      expect(screen.getByText("Custom Store Ring")).toBeInTheDocument();
      expect(screen.getByLabelText("STORE ADDRESS")).toHaveValue(
        "https://example-jeweler.myshopify.com",
      );
    });
    expect(collectionRequestCount("https://stienhardt.com")).toBe(
      defaultCollectionRequestsBeforeSwitch,
    );
    expect(collectionRequestCount("https://example-jeweler.myshopify.com")).toBe(2);
  });

  it("selects all products across multiple collections and every product page", async () => {
    const makeProduct = (prefix: string, index: number) => ({
      id: prefix === "ring" ? 1000 + index : 2000 + index,
      title: `${prefix === "ring" ? "Ring" : "Earring"} ${String(index).padStart(2, "0")}`,
      handle: `${prefix}-${index}`,
      images: [],
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const requestUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(requestUrl, window.location.origin);
      const type = url.searchParams.get("type");
      if (type === "collections") {
        return new Response(
          JSON.stringify({
            collections: [
              {
                id: 1,
                title: "Rings",
                handle: "rings",
                products_count: 25,
                image: null,
              },
              {
                id: 2,
                title: "Earrings",
                handle: "earrings",
                products_count: 1,
                image: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      const handle = url.searchParams.get("handle");
      const page = Number(url.searchParams.get("page"));
      const pageProducts =
        handle === "rings"
          ? page === 1
            ? Array.from({ length: 24 }, (_, index) => makeProduct("ring", index + 1))
            : [makeProduct("ring", 25)]
          : [makeProduct("earring", 1)];
      return new Response(JSON.stringify({ products: pageProducts }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(screen.getByText("Earring 01")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByRole("checkbox", { name: "Select collection Rings" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select collection Earrings" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Select all products" }));
    await waitFor(() => {
      const matches = screen.getAllByText("26");
      const dockMatch = matches.find((node) =>
        node.parentElement?.textContent?.includes("26 products selected"),
      );
      expect(dockMatch).toBeTruthy();
    });

    const ringPagesRequested = fetchMock.mock.calls.filter(([input]) => {
      const requestUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(requestUrl, window.location.origin);
      return (
        url.searchParams.get("type") === "products" && url.searchParams.get("handle") === "rings"
      );
    });
    expect(
      ringPagesRequested.some(([input]) => {
        const requestUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        return new URL(requestUrl, window.location.origin).searchParams.get("page") === "2";
      }),
    ).toBe(true);
  });

  it("loads the next product page automatically when the list reaches its scroll sentinel", async () => {
    class ImmediateIntersectionObserver {
      root: Element | Document | null = null;
      rootMargin = "";
      scrollMargin = "";
      thresholds: number[] = [];

      constructor(private readonly callback: IntersectionObserverCallback) {}

      observe(target: Element) {
        this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this);
      }

      unobserve() {}
      disconnect() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    vi.stubGlobal("IntersectionObserver", ImmediateIntersectionObserver);

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const requestUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(requestUrl, window.location.origin);
      if (url.searchParams.get("type") === "collections") {
        return new Response(
          JSON.stringify({
            collections: [
              {
                id: 1,
                title: "Rings",
                handle: "rings",
                products_count: 25,
                image: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const page = Number(url.searchParams.get("page"));
      const products =
        page === 1
          ? Array.from({ length: 24 }, (_, index) => ({
              id: index + 1,
              title: `Ring ${String(index + 1).padStart(2, "0")}`,
              handle: `ring-${index + 1}`,
              images: [],
            }))
          : [{ id: 25, title: "Ring 25", handle: "ring-25", images: [] }];
      return new Response(JSON.stringify({ products }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);

    await waitFor(
      () => {
        expect(screen.getByText("Ring 25")).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
    expect(screen.queryByRole("button", { name: /Load more products/i })).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) => {
        const requestUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const url = new URL(requestUrl, window.location.origin);
        return url.searchParams.get("type") === "products" && url.searchParams.get("page") === "2";
      }),
    ).toBe(true);
  });

  it("fetches image details from a URL in /inspect and shows PDF download & A–Z tags", async () => {
    const jpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x01,
      0x2c, 0x01, 0x2c, 0x00, 0x00, 0xff, 0xd9,
    ]);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(jpegBytes, {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      }),
    );

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/inspect"] }),
    });
    render(<RouterProvider router={router} />);

    const urlInput = await screen.findByLabelText(/Image URL to inspect/i);
    fireEvent.change(urlInput, {
      target: { value: "https://cdn.shopify.com/s/files/1/diamond-stud.jpg" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Fetch image details/i }));

    await waitFor(
      () => {
        expect(screen.getByRole("heading", { name: "diamond-stud.jpg" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Download PDF/i })).toBeEnabled();
      },
      { timeout: 4000 },
    );
    expect(screen.getByRole("button", { name: /Verify clean/i })).toBeEnabled();

    const expandTagsBtn = screen.getByRole("button", { name: /View all \d+ tags \(A–Z\)/i });
    fireEvent.click(expandTagsBtn);
    await waitFor(() => {
      expect(screen.getAllByText("JFIF Version").length).toBeGreaterThanOrEqual(2);
    });
  });

  it("includes an Inspect link on catalog product cards pointing to /inspect", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("type=collections")) {
        return new Response(
          JSON.stringify({
            collections: [
              { id: 1, title: "Rings", handle: "rings", products_count: 1, image: null },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          products: [
            {
              id: 101,
              title: "Emerald Solitaire",
              handle: "emerald-solitaire",
              vendor: "Studio",
              images: [{ src: "https://cdn.shopify.com/s/files/1/ring.jpg" }],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);

    const inspectLink = await screen.findByRole("link", { name: /Inspect/i });
    expect(inspectLink).toHaveAttribute("href", expect.stringContaining("/inspect"));
    expect(inspectLink).toHaveAttribute("href", expect.stringContaining("emerald-solitaire"));
  });

  it("requires PIN 9652 when locked, unlocks Studio Vault, and re-locks on Log out", async () => {
    lockVaultSession();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ collections: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);

    const pinInput = await screen.findByLabelText(/Enter Access PIN/i);
    expect(pinInput.getAttribute("placeholder")).not.toContain("9652");
    expect(document.body.textContent).not.toContain("9652");
    fireEvent.change(pinInput, { target: { value: "1111" } });
    fireEvent.click(screen.getByRole("button", { name: /Unlock Studio Vault/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Invalid access PIN/i);

    fireEvent.change(pinInput, { target: { value: "9652" } });
    fireEvent.click(screen.getByRole("button", { name: /Unlock Studio Vault/i }));

    const logoutBtn = await screen.findByRole("button", { name: /Log out/i });
    expect(logoutBtn).toBeInTheDocument();

    fireEvent.click(logoutBtn);
    expect(await screen.findByRole("heading", { name: /Enter Access PIN/i })).toBeInTheDocument();
  });

  it("renders the /folder-clean route with KPI cards and dynamic naming controls", async () => {
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/folder-clean"] }),
    });
    render(<RouterProvider router={router} />);

    expect(
      await screen.findByRole("heading", { name: /Folder Tree Metadata & History Cleaner/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/IMAGE STARTING NAME PREFIX/i)).toBeInTheDocument();
    expect(screen.getByText(/Pending Files/i)).toBeInTheDocument();
  });

  it("renders the /rank-studio route with Rank Score, XML Sitemap & Merchant TSV exports", async () => {
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/rank-studio"] }),
    });
    render(<RouterProvider router={router} />);

    expect(
      await screen.findByRole("heading", { name: /Viral & Google Instant-Rank Studio/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /image-sitemap\.xml/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Merchant TSV/i })).toBeInTheDocument();
  });

  it("scans Any Weblink on / and asks for the download folder name before starting export", async () => {
    const cleanJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0xff, 0xd9]);
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:mock-zip"),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/shopify?")) {
        return new Response(JSON.stringify({ collections: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.startsWith("/api/weblink?")) {
        return new Response(
          JSON.stringify({
            kind: "webpage",
            sourceUrl: "https://example.com/lookbook",
            pageTitle: "Autumn Showcase",
            assets: [
              {
                id: "img-1",
                url: "https://cdn.example.com/hero.jpg",
                kind: "image",
                filename: "hero.jpg",
                label: "Image 1 · Page Image",
                sourceTag: "Page Image",
              },
              {
                id: "vid-1",
                url: "https://cdn.example.com/clip.mp4",
                kind: "video",
                filename: "clip.mp4",
                label: "Video 1 · HTML5 Video",
                sourceTag: "HTML5 Video",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("clip.mp4")) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "Content-Type": "video/mp4" },
        });
      }
      return new Response(cleanJpeg, {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      });
    });

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);

    fireEvent.click(await screen.findByRole("tab", { name: /Any Weblink/i }));
    const linkInput = await screen.findByLabelText(/ANY WEBSITE OR MEDIA LINK/i);
    fireEvent.change(linkInput, { target: { value: "https://example.com/lookbook" } });
    fireEvent.click(screen.getByRole("button", { name: /Scan web link/i }));

    expect(await screen.findByText("hero.jpg")).toBeInTheDocument();
    expect(screen.getByText("clip.mp4")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Download all \(2\)/i }));
    const folderInput = await screen.findByRole("textbox", { name: /Download folder name/i });
    fireEvent.change(folderInput, { target: { value: "Custom Lookbook Folder" } });
    fireEvent.click(screen.getByRole("button", { name: /Start Download/i }));

    await waitFor(
      () => {
        expect(
          screen.getByText(/Downloaded 2 media file\(s\) into folder "Custom Lookbook Folder"/i),
        ).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
  });

  it("renders /non-shopify catalog, loads categories dynamically, and asks folder name before download", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/non-shopify?type=collections")) {
        return new Response(
          JSON.stringify({
            engine: "sitemap+html",
            origin: "https://vibhini.com",
            siteTitle: "VIBHINI",
            collections: [
              {
                id: "rings",
                title: "Rings",
                handle: "rings",
                url: "https://vibhini.com/rings/",
                products_count: 1,
                image: null,
                source: "sitemap",
              },
            ],
            initialCollectionHandle: "rings",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("/api/non-shopify?type=products")) {
        return new Response(
          JSON.stringify({
            products: [
              {
                id: "https://vibhini.com/rings/quill/",
                title: "Quill Emerald Solitaire",
                handle: "quill-emerald-solitaire",
                url: "https://vibhini.com/rings/quill/",
                collectionHandle: "rings",
                images: [{ src: "https://vibhini.com/media/quill.jpg" }],
              },
            ],
            hasMore: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/non-shopify"] }),
    });
    render(<RouterProvider router={router} />);

    expect(await screen.findByText("Quill Emerald Solitaire")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Download category/i }));
    expect(
      await screen.findByRole("textbox", { name: /Download folder name/i }),
    ).toBeInTheDocument();
  });
});
