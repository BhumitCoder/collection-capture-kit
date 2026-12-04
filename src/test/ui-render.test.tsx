import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { routeTree } from "@/routeTree.gen";

describe("Studio Vault pages", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem("studio-vault-store-address");
    vi.restoreAllMocks();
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
        screen.getByRole("heading", { name: /Image details & clean copies/i }),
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
});
